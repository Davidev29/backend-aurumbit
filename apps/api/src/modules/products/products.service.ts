import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  CreateProductDto,
  CreateVersionDto,
  PRODUCT_IMMUTABLE_FIELDS,
  PRODUCT_PLATFORM_IDS,
  PRODUCT_SLUG_PATTERN,
  ReplaceProductDto,
  UpdateProductDto,
} from './dto';

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

function isNotFound(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025';
}

export type ProductImageView = {
  id: string;
  filename: string;
  originalName: string;
  mime: string;
  size: number;
  url: string;
  createdAt: Date;
};

export function imageUrlOf(filename: string): string {
  return `/v1/product-images/${filename}`;
}

export type ProductDetail = {
  id: string;
  code: string;
  name: string;
  slug: string;
  description: string | null;
  status: string;
  machinesAllowed: number;
  // Slugs do catálogo canônico, já normalizados (dedup + ordem canônica).
  // [] = nenhuma plataforma declarada (NÃO é "todas").
  platforms: string[];
  deliveryMode: string;
  createdAt: Date;
  updatedAt: Date;
  versions: Array<{ id: string; version: string; changelog: string | null; createdAt: Date }>;
  images: ProductImageView[];
};

const PLATFORM_SET: ReadonlySet<string> = new Set(PRODUCT_PLATFORM_IDS);

/**
 * LISTA BRANCA de escrita de produto (`PATCH`/`PUT`).
 *
 * A chave é o nome PÚBLICO do campo no corpo; o valor é o campo do model Prisma.
 * O objeto de escrita é montado SÓ a partir daqui: nenhuma chave vem do payload
 * do cliente. Um corpo com `{"platforms; DROP TABLE products": 1}` nunca chega
 * ao banco: a chave não existe no mapa e é recusada por `assertWritableShape`.
 *
 * A ordem do array é fixa (não a ordem de chegada do JSON) para o teste poder
 * afirmar o objeto exato.
 */
const WRITABLE_COLUMNS: ReadonlyArray<{ key: string; field: string; nullable?: boolean }> = [
  { key: 'name', field: 'name' },
  { key: 'slug', field: 'slug' },
  { key: 'description', field: 'description', nullable: true },
  { key: 'machinesAllowed', field: 'machinesAllowed' },
  { key: 'platforms', field: 'platforms' },
  { key: 'deliveryMode', field: 'deliveryMode' },
];

const WRITABLE_KEYS: readonly string[] = WRITABLE_COLUMNS.map((c) => c.key);

/** Só `description` aceita `null` (limpar). Os demais são NOT NULL no banco. */
const NULLABLE_KEYS: ReadonlySet<string> = new Set(
  WRITABLE_COLUMNS.filter((c) => c.nullable).map((c) => c.key),
);

export type ProductWriteInput = UpdateProductDto | ReplaceProductDto;

/**
 * Recusa campos proibidos (imutáveis) e chaves desconhecidas ANTES do banco.
 *
 * Dupla função, de propósito:
 * - no caminho HTTP o `ValidationPipe` global já barrou `code`/`status`/preço
 *   com 400 e o motivo; aqui o mesmo conjunto é recusado de novo porque esta
 *   função é a barreira para quem chama o service sem passar pelo pipe;
 * - chave totalmente fora do catálogo (`tags`, `__proto__`, `slug = 1`...)
 *   também é RECUSADA (422), nunca "ignorada em silêncio": ignorar faria o
 *   operador acreditar que salvou um campo que não existe.
 *
 * PRESENÇA = valor definido, não existência da chave: o tsconfig do repo
 * compila para ES2022 (`useDefineForClassFields`), então a instância do DTO
 * já vem com TODAS as propriedades declaradas como `undefined` — `Object.keys`
 * do DTO inclui `code` mesmo quando o cliente não mandou nada. Julgar por
 * `key in dto` rejeitaria todo patch.
 */
export function assertWritableShape(input: unknown): void {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new BadRequestException('O corpo da requisição deve ser um objeto JSON com os campos do produto.');
  }
  const record = input as Record<string, unknown>;
  const forbidden = PRODUCT_IMMUTABLE_FIELDS;
  for (const key of Object.keys(record)) {
    if (record[key] === undefined) continue;
    const reason = forbidden[key];
    if (reason) throw new UnprocessableEntityException(reason);
    if (!WRITABLE_KEYS.includes(key)) {
      throw new UnprocessableEntityException(
        `O campo "${key}" não pode ser editado em produto. Campos editáveis: ${WRITABLE_KEYS.join(', ')}.`,
      );
    }
  }
}

/**
 * Núcleo compartilhado por PATCH e PUT.
 *
 * `requireAll` é a ÚNICA diferença entre os dois verbos:
 * - PATCH (`false`): campos presentes mudam, ausentes ficam; nada presente = 400;
 * - PUT (`true`): a ausência de qualquer campo é 400 listando o que falta —
 *   é isto que impede "degradar PUT em update parcial" e a divergência
 *   silenciosa entre o que o operador acha que gravou e o que ficou gravado.
 */
function assertWritableValues(input: Record<string, unknown>, requireAll: boolean): void {
  if (requireAll) {
    const missing = WRITABLE_KEYS.filter((key) => input[key] === undefined);
    if (missing.length > 0) {
      throw new BadRequestException(
        `A substituição total (PUT) exige todos os campos do produto. Faltam: ${missing.join(', ')}.`,
      );
    }
    // A substituição total exige produto completo, então precisa declarar onde
    // ele roda — igual ao `POST /v1/products`. O PATCH libera `[]` porque é
    // edição pontual e um produto em pré-venda pode ficar legitimamente sem
    // plataforma declarada (é o padrão do banco). Espelha exatamente a BFF
    // admin, que é o chamador canônico — as duas pontas precisam dar a mesma
    // resposta.
    if (Array.isArray(input.platforms) && normalizePlatforms(input.platforms).length === 0) {
      throw new UnprocessableEntityException(
        'A substituição total (PUT) exige ao menos uma plataforma. Para retirar todas, use a edição parcial (PATCH).',
      );
    }
  } else if (WRITABLE_KEYS.every((key) => input[key] === undefined)) {
    throw new BadRequestException(
      `Nada a alterar: informe ao menos um destes campos — ${WRITABLE_KEYS.join(', ')}.`,
    );
  }
  // `null` é valor válido SÓ onde a coluna aceita (description). Nos demais é
  // erro de tipo explícito, não "apaga a coluna".
  for (const key of WRITABLE_KEYS) {
    if (input[key] === null && !NULLABLE_KEYS.has(key)) {
      throw new UnprocessableEntityException(
        `O campo "${key}" não aceita valor nulo. Para limpar as plataformas, envie uma lista vazia na edição parcial (PATCH).`,
      );
    }
  }
  if (typeof input.slug === 'string' && !PRODUCT_SLUG_PATTERN.test(input.slug)) {
    throw new UnprocessableEntityException(
      'O slug deve usar apenas letras minúsculas, números e hífen simples (ex.: "aurum-pro").',
    );
  }
}

/**
 * Normaliza a lista de plataformas vinda do caller: trim + dedup + ordem
 * CANÔNICA do catálogo (windows, macos, linux, web, apple) — nunca a ordem de
 * chegada nem alfabética, senão o mesmo conjunto produce bytes diferentes no
 * banco e quebra comparação/ordenação.
 *
 * Fail-closed: slug fora do catálogo é REJEITADO (400), nunca descartado em
 * silêncio — "aceitar e ignorar" faria o admin achar que salvou uma plataforma
 * que o sistema nunca vai reconhecer.
 */
export function normalizePlatforms(input: readonly string[] | null | undefined): string[] {
  if (input === null || input === undefined) return [];
  const trimmed = input.map((raw) => (typeof raw === 'string' ? raw.trim() : String(raw)));
  const unknown = trimmed.filter((slug) => !PLATFORM_SET.has(slug));
  if (unknown.length > 0) {
    throw new BadRequestException(
      `platform desconhecida: ${[...new Set(unknown)].join(', ')} (válidas: ${PRODUCT_PLATFORM_IDS.join(', ')})`,
    );
  }
  const wanted = new Set(trimmed);
  return PRODUCT_PLATFORM_IDS.filter((slug) => wanted.has(slug));
}

function platformsOf(value: Prisma.JsonValue): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function toProductView(row: {
  id: string;
  code: string;
  name: string;
  slug: string;
  description: string | null;
  status: string;
  machinesAllowed: number;
  platforms: Prisma.JsonValue;
  deliveryMode: string;
  createdAt: Date;
  updatedAt: Date;
}): Omit<ProductDetail, 'versions' | 'images'> {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    slug: row.slug,
    description: row.description,
    status: row.status,
    machinesAllowed: row.machinesAllowed,
    platforms: platformsOf(row.platforms),
    deliveryMode: row.deliveryMode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toImageView(row: {
  id: string;
  filename: string;
  originalName: string;
  mime: string;
  sizeBytes: number;
  createdAt: Date;
}): ProductImageView {
  return {
    id: row.id,
    filename: row.filename,
    originalName: row.originalName,
    mime: row.mime,
    size: row.sizeBytes,
    url: imageUrlOf(row.filename),
    createdAt: row.createdAt,
  };
}

@Injectable()
export class ProductsService {
  constructor(private readonly prisma: PrismaService) {}

  private async listImages(productId: string): Promise<ProductImageView[]> {
    const rows = await this.prisma.productsProductImage.findMany({
      where: { productId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toImageView);
  }

  async listProducts(): Promise<Omit<ProductDetail, 'versions' | 'images'>[]> {
    // Catálogo público: só linhas ACTIVE.
    const rows = await this.prisma.productsProduct.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { code: 'asc' },
    });
    return rows.map(toProductView);
  }

  async getProduct(code: string): Promise<ProductDetail> {
    const row = await this.prisma.productsProduct.findUnique({
      where: { code },
      include: {
        versions: { orderBy: { createdAt: 'asc' } },
        images: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!row) throw new NotFoundException(`product ${code} não encontrado`);
    return {
      ...toProductView(row),
      versions: row.versions.map((v) => ({ id: v.id, version: v.version, changelog: v.changelog, createdAt: v.createdAt })),
      images: row.images.map(toImageView),
    };
  }

  async createProduct(dto: CreateProductDto): Promise<Omit<ProductDetail, 'versions' | 'images'>> {
    // Valida ANTES de tocar o banco: plataforma inválida não chega ao INSERT.
    const platforms = normalizePlatforms(dto.platforms);
    try {
      const row = await this.prisma.productsProduct.create({
        data: {
          code: dto.code,
          name: dto.name,
          slug: dto.slug,
          description: dto.description ?? null,
          status: dto.status ?? 'ACTIVE',
          machinesAllowed: dto.machinesAllowed ?? 3,
          platforms,
          deliveryMode: dto.deliveryMode ?? 'OFFLINE',
        },
      });
      return toProductView(row);
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('product code/slug já existe');
      throw e;
    }
  }

  async addVersion(code: string, dto: CreateVersionDto): Promise<{ id: string; version: string }> {
    const product = await this.prisma.productsProduct.findUnique({ where: { code }, select: { id: true } });
    if (!product) throw new NotFoundException(`product ${code} não encontrado`);
    try {
      const row = await this.prisma.productsProductVersion.create({
        data: { productId: product.id, version: dto.version, changelog: dto.changelog ?? null },
        select: { id: true, version: true },
      });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('versão já existe para este produto');
      throw e;
    }
  }

  async archiveProduct(code: string): Promise<{ code: string; status: string }> {
    const out = await this.prisma.productsProduct.updateMany({
      where: { code, status: { not: 'ARCHIVED' } },
      data: { status: 'ARCHIVED' },
    });
    if (out.count === 0) throw new NotFoundException(`product ${code} não encontrado ou já arquivado`);
    return { code, status: 'ARCHIVED' };
  }

  /**
   * `PATCH /v1/products/:code` — só os campos presentes mudam; ausente = intacto.
   *
   * Idempotente por construção: o objeto de escrita é derivado do corpo, não do
   * estado anterior, e não acumula nada (sem append de versão/plano). Repetir o
   * mesmo corpo deixa o mesmo estado — o único valor que anda é `updatedAt`, que
   * é metadata de auditoria, não conteúdo.
   */
  async updateProduct(code: string, dto: UpdateProductDto): Promise<ProductDetail> {
    return this.writeProduct(code, dto, false);
  }

  /** `PUT /v1/products/:code` — substituição total (todos os campos obrigatórios). */
  async replaceProduct(code: string, dto: ReplaceProductDto): Promise<ProductDetail> {
    return this.writeProduct(code, dto, true);
  }

  /**
   * Um (e só um) `update` do produto. O objeto de escrita é montado a partir da
   * lista branca (nunca do payload cru) e o `where` é o `code` imutável; o
   * retorno já é o estado gravado, sem segunda ida ao banco para decidir.
   *
   * As 2 leituras seguintes (versões + imagens) só MONTAM o detalhe; não
   * participam da decisão de gravação. Não há N+1: são exatamente 2, fixas.
   */
  private async writeProduct(
    code: string,
    input: ProductWriteInput,
    requireAll: boolean,
  ): Promise<ProductDetail> {
    assertWritableShape(input);
    const record = input as Record<string, unknown>;
    assertWritableValues(record, requireAll);

    const data: Prisma.ProductsProductUpdateInput = {};
    for (const { key, field } of WRITABLE_COLUMNS) {
      if (record[key] === undefined) continue; // ausente = preservado
      (data as Record<string, unknown>)[field] =
        key === 'platforms' ? normalizePlatforms(record.platforms as string[]) : record[key];
    }

    let row;
    try {
      row = await this.prisma.productsProduct.update({ where: { code }, data });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const wanted = record.slug;
        throw new ConflictException(
          typeof wanted === 'string' && wanted.length > 0
            ? `O slug "${wanted}" já está em uso por outro produto.`
            : 'Este slug já está em uso por outro produto.',
        );
      }
      if (isNotFound(e)) throw new NotFoundException(`product ${code} não encontrado`);
      throw e;
    }

    const [versions, images] = await Promise.all([
      this.prisma.productsProductVersion.findMany({
        where: { productId: row.id },
        orderBy: { createdAt: 'asc' },
      }),
      this.listImages(row.id),
    ]);
    return {
      ...toProductView(row),
      versions: versions.map((v) => ({ id: v.id, version: v.version, changelog: v.changelog, createdAt: v.createdAt })),
      images,
    };
  }
}
