import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
  ValidationPipe,
} from '@nestjs/common';
import { createTestDb, type TestDb } from '../../common/testing/sqlite-test-db';
import { PRODUCT_IMMUTABLE_FIELDS, ReplaceProductDto, UpdateProductDto } from './dto';
import { assertWritableShape, normalizePlatforms, ProductsService } from './products.service';

jest.setTimeout(30_000);

/**
 * PATCH/PUT de produto (Lane E) contra SQLite real: cada asserção prova algo
 * observável (estado no banco, normalização, tipo/código do erro) e nenhum mock
 * "passa sem provar".
 */

function messageOf(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => {
      throw new Error('a promise deveria ter rejeitado');
    },
    (e: unknown) => {
      const response = (e as { getResponse?: () => { message?: unknown } }).getResponse?.();
      const message = response?.message;
      return Array.isArray(message) ? message.join(' | ') : String(message ?? e);
    },
  );
}

/** Espelha `main.ts`: whitelist + forbidNonWhitelisted + transform. */
function bodyPipe(): ValidationPipe {
  return new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
}

const PATCH_META = { type: 'body' as const, metatype: UpdateProductDto };
const PUT_META = { type: 'body' as const, metatype: ReplaceProductDto };

describe('ProductsService PATCH/PUT (SQLite real)', () => {
  let db: TestDb;
  let svc: ProductsService;

  const row = (code = 'AURUM_X') => db.prisma.productsProduct.findUniqueOrThrow({ where: { code } });

  beforeAll(async () => {
    db = await createTestDb();
  });

  afterAll(async () => {
    await db.cleanup();
  });

  beforeEach(async () => {
    await db.prisma.productsProductImage.deleteMany();
    await db.prisma.productsProductVersion.deleteMany();
    await db.prisma.productsProduct.deleteMany();
    await db.prisma.productsProduct.create({
      data: {
        code: 'AURUM_X',
        name: 'Aurum X',
        slug: 'aurum-x',
        description: 'texto original',
        platforms: ['windows'],
      },
    });
    await db.prisma.productsProduct.create({
      data: { code: 'AURUM_PRO', name: 'Aurum Pro', slug: 'aurum-pro' },
    });
    svc = new ProductsService(db.prisma);
  });

  describe('PATCH — atualização parcial', () => {
    it('muda SÓ os campos enviados: os ausentes ficam intactos', async () => {
      const detail = await svc.updateProduct('AURUM_X', { name: 'Aurum X Plus', machinesAllowed: 5 });
      expect(detail).toMatchObject({ name: 'Aurum X Plus', machinesAllowed: 5 });
      expect(await row()).toMatchObject({
        name: 'Aurum X Plus',
        machinesAllowed: 5,
        slug: 'aurum-x',
        description: 'texto original',
        platforms: ['windows'],
        deliveryMode: 'OFFLINE',
      });
    });

    it('é idempotente: 2 execuções do mesmo corpo → mesmo estado', async () => {
      await svc.updateProduct('AURUM_X', { description: null });
      const first = await row();
      await svc.updateProduct('AURUM_X', { description: null });
      const second = await row();
      expect(second).toMatchObject({ description: first.description, name: first.name });
      expect(second.description).toBeNull();
    });

    it('preserva a descrição quando o PATCH não a menciona (PUT zera; PATCH não)', async () => {
      await svc.updateProduct('AURUM_X', { machinesAllowed: 7 });
      expect((await row()).description).toBe('texto original');

      await svc.replaceProduct('AURUM_X', {
        name: 'Aurum X',
        slug: 'aurum-x',
        description: null,
        machinesAllowed: 3,
        platforms: ['windows'],
        deliveryMode: 'OFFLINE',
      });
      expect((await row()).description).toBeNull();
    });

    it('body vazio (ou só campos proibidos) → 400 e o banco NÃO é tocado', async () => {
      const before = await row();
      await expect(svc.updateProduct('AURUM_X', {})).rejects.toBeInstanceOf(BadRequestException);
      expect(await messageOf(svc.updateProduct('AURUM_X', {}))).toContain('Nada a alterar');
      expect(await row()).toMatchObject({ name: before.name, updatedAt: before.updatedAt });
    });

    it('code/status/preço no body → recusado COM O MOTIVO, sem tocar o banco', async () => {
      const before = await row();
      for (const [field, value] of [
        ['code', 'AURUM_Y'],
        ['status', 'ARCHIVED'],
        ['priceCents', 1000],
        ['monthlyPriceCents', 1000],
        ['annualPriceCents', 1000],
      ] as const) {
        await expect(svc.updateProduct('AURUM_X', { [field]: value })).rejects.toBeInstanceOf(
          UnprocessableEntityException,
        );
        expect(await messageOf(svc.updateProduct('AURUM_X', { [field]: value }))).toBe(
          PRODUCT_IMMUTABLE_FIELDS[field],
        );
      }
      expect(await row()).toMatchObject({ code: before.code, name: before.name, status: before.status });
    });

    it('`code` imutável: a mensagem aponta o caminho certo (novo produto, não patch)', async () => {
      const msg = await messageOf(svc.updateProduct('AURUM_X', { code: 'OUTRO' } as never));
      expect(msg).toContain('crie um produto novo');
      expect(msg).toContain('licenças');
    });

    it('404 quando o code não existe', async () => {
      await expect(svc.updateProduct('NAO_EXISTE', { name: 'X' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('409 (não 500) quando o slug colide com outro produto', async () => {
      await expect(svc.updateProduct('AURUM_X', { slug: 'aurum-pro' })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(await messageOf(svc.updateProduct('AURUM_X', { slug: 'aurum-pro' }))).toContain(
        'slug "aurum-pro" já está em uso',
      );
      expect((await row()).slug).toBe('aurum-x'); // nada gravado
    });

    it('erro de banco que não é unicidade sobe intacto (não vira 409 enganoso)', async () => {
      const boom = new Error('deadlock');
      const spy = jest.spyOn(db.prisma.productsProduct, 'update').mockRejectedValueOnce(boom);
      await expect(svc.updateProduct('AURUM_X', { name: 'X' })).rejects.toBe(boom);
      spy.mockRestore();
    });

    it('validação fail-closed: plataforma/slug inválidos não chegam ao banco', async () => {
      const before = await row();
      await expect(svc.updateProduct('AURUM_X', { platforms: ['windows', 'android'] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      for (const slug of ['Aurum Pro', 'aurum--pro', 'aurum_pro']) {
        await expect(svc.updateProduct('AURUM_X', { slug })).rejects.toBeInstanceOf(
          UnprocessableEntityException,
        );
      }
      expect(await row()).toMatchObject({ slug: before.slug, platforms: before.platforms });
    });

    it('platforms é normalizado (ordem canônica) antes de gravar', async () => {
      await svc.updateProduct('AURUM_X', { platforms: ['web', 'windows', 'windows'] });
      expect((await row()).platforms).toEqual(['windows', 'web']);
      expect(normalizePlatforms(['web', 'windows', 'windows'])).toEqual(['windows', 'web']);
    });

    it('`platforms: []` limpa a lista (não é rejeitado) e `platforms: null` é erro', async () => {
      await svc.updateProduct('AURUM_X', { platforms: [] });
      expect((await row()).platforms).toEqual([]);
      await expect(svc.updateProduct('AURUM_X', { platforms: null as never })).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
    });

    it('`machinesAllowed: null` é erro (coluna NOT NULL), não "apaga a coluna"', async () => {
      await expect(
        svc.updateProduct('AURUM_X', { machinesAllowed: null as never }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('monta o detalhe com versões e imagens do produto', async () => {
      await db.prisma.productsProductVersion.create({
        data: { productId: (await row()).id, version: '1.0.0' },
      });
      const detail = await svc.updateProduct('AURUM_X', { name: 'Y' });
      expect(detail.versions.map((v) => v.version)).toEqual(['1.0.0']);
      expect(detail.images).toEqual([]);
    });
  });

  describe('PUT — substituição total', () => {
    const full = {
      name: 'Aurum X',
      slug: 'aurum-x',
      description: 'texto',
      machinesAllowed: 3,
      platforms: ['windows'],
      deliveryMode: 'OFFLINE',
    };

    it('grava todos os campos de uma vez', async () => {
      await svc.replaceProduct('AURUM_X', { ...full, description: "d'água" });
      expect(await row()).toMatchObject({ ...full, description: "d'água" });
    });

    it('falta 1 campo → 400 listando o que falta, sem tocar o banco', async () => {
      const { deliveryMode: _omitted, ...rest } = full;
      const before = await row();
      const msg = await messageOf(svc.replaceProduct('AURUM_X', rest));
      expect(msg).toContain('Faltam: deliveryMode');
      expect(msg).toContain('PUT');
      expect(await row()).toMatchObject({ deliveryMode: before.deliveryMode, name: before.name });
    });

    it('PUT sem NENHUM campo → 400 (não "sucesso" com tudo intacto)', async () => {
      const msg = await messageOf(svc.replaceProduct('AURUM_X', {}));
      expect(msg).toContain('Faltam');
    });

    it('`description: null` explícito ZERA (a diferença em relação ao PATCH)', async () => {
      const detail = await svc.replaceProduct('AURUM_X', { ...full, description: null });
      expect(detail.description).toBeNull();
      expect((await row()).description).toBeNull();
    });

    it('mesmas travas do PATCH: code/status, plataformas e slug', async () => {
      await expect(
        svc.replaceProduct('AURUM_X', { ...full, code: 'NOVO' } as never),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      await expect(
        svc.replaceProduct('AURUM_X', { ...full, status: 'DRAFT' } as never),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      await expect(
        svc.replaceProduct('AURUM_X', { ...full, platforms: ['android'] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('404 para code inexistente', async () => {
      await expect(svc.replaceProduct('NAO_EXISTE', full)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('409 quando o slug novo pertence a outro produto', async () => {
      await expect(
        svc.replaceProduct('AURUM_X', { ...full, slug: 'aurum-pro' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('Lista branca — o corpo do cliente NUNCA vira campo do model', () => {
    it('chave estranha é recusada (422), não ignorada em silêncio', async () => {
      const msg = await messageOf(svc.updateProduct('AURUM_X', { name: 'ok', tags: ['x'] } as never));
      expect(msg).toContain('O campo "tags" não pode ser editado');
      expect(msg).toContain('name, slug, description, machinesAllowed, platforms, deliveryMode');
    });

    it('`__proto__` e `constructor` no corpo não viram campo nem poluem o protótipo', async () => {
      // `JSON.parse` cria a própria chave `__proto__` (ao contrário de literal).
      const hostile = JSON.parse('{"name":"ok","__proto__":{"polluted":true}}') as Record<string, unknown>;
      await expect(svc.updateProduct('AURUM_X', hostile as never)).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
      expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

      await expect(
        svc.updateProduct('AURUM_X', JSON.parse('{"constructor":"x"}')),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('corpo que não é objeto JSON → 400', () => {
      expect(() => assertWritableShape("name='x'")).toThrow(BadRequestException);
      expect(() => assertWritableShape(null)).toThrow(BadRequestException);
      expect(() => assertWritableShape([])).toThrow(BadRequestException);
    });

    /**
     * REGRA F-15: `platforms: []` é VÁLIDO no PATCH e INVÁLIDO no PUT.
     * Os testes travam a divergência: se alguém voltar a aceitar `[]` no PUT
     * (ou recusar no PATCH), falha.
     */
    describe('F-15: lista vazia de plataformas por verbo', () => {
      it('PATCH com platforms: [] GRAVA a lista vazia (limpeza legítima)', async () => {
        const out = await svc.updateProduct('AURUM_X', { platforms: [] });
        expect(out.platforms).toEqual([]);
        expect((await row()).platforms).toEqual([]);
      });

      it('PATCH com platforms: [] é idempotente (2ª chamada = mesmo estado)', async () => {
        const first = await svc.updateProduct('AURUM_X', { platforms: [] });
        const second = await svc.updateProduct('AURUM_X', { platforms: [] });
        expect(first.platforms).toEqual(second.platforms);
        expect(first.platforms).toEqual([]);
      });

      it('PUT com platforms: [] é RECUSADO e o banco não é tocado', async () => {
        const before = await row();
        await expect(
          svc.replaceProduct('AURUM_X', {
            name: 'Aurum X',
            slug: 'aurum-x',
            description: 'texto',
            machinesAllowed: 3,
            platforms: [],
            deliveryMode: 'OFFLINE',
          }),
        ).rejects.toBeInstanceOf(UnprocessableEntityException);
        expect(await row()).toMatchObject({ platforms: before.platforms, name: before.name });
      });

      it('a mensagem do PUT manda usar o PATCH (caminho correto, não erro opaco)', async () => {
        const err = await svc
          .replaceProduct('AURUM_X', {
            name: 'Aurum X',
            slug: 'aurum-x',
            description: 'texto',
            machinesAllowed: 3,
            platforms: [],
            deliveryMode: 'OFFLINE',
          })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(UnprocessableEntityException);
        expect(String((err as Error).message)).toContain('PATCH');
        expect(String((err as Error).message)).toContain('plataforma');
      });

      it('PUT com 1 plataforma continua aceito (não regrediu a validação)', async () => {
        const out = await svc.replaceProduct('AURUM_X', {
          name: 'Aurum X',
          slug: 'aurum-x',
          description: 'texto',
          machinesAllowed: 3,
          platforms: ['windows'],
          deliveryMode: 'OFFLINE',
        });
        expect(out.platforms).toEqual(['windows']);
      });

      it('PATCH que NÃO toca platforms preserva as existentes (não zera por acidente)', async () => {
        await svc.updateProduct('AURUM_X', { name: 'Outro nome' });
        expect((await row()).platforms).toEqual(['windows']);
      });

      it('a mensagem de `null` em platforms aponta o caminho do PATCH', async () => {
        const err = await svc
          .updateProduct('AURUM_X', { platforms: null as unknown as string[] })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(UnprocessableEntityException);
        expect(String((err as Error).message)).toContain('PATCH');
      });
    });
  });

  describe('DTO + ValidationPipe real (o mesmo pipe global de main.ts)', () => {
    it('PATCH aceita update parcial e preserva o que não veio', async () => {
      const dto = await bodyPipe().transform({ name: 'Novo nome' }, PATCH_META);
      expect((dto as UpdateProductDto).name).toBe('Novo nome');
      expect((dto as UpdateProductDto).slug).toBeUndefined();
    });

    it('PATCH recusa code/status/preço com o motivo (não o genérico do forbid)', async () => {
      for (const [field, value] of [
        ['code', 'OUTRO'],
        ['status', 'ARCHIVED'],
        ['priceCents', 100],
      ] as const) {
        const err = await bodyPipe()
          .transform({ name: 'ok', [field]: value }, PATCH_META)
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(BadRequestException);
        expect(await messageOf(Promise.reject(err))).toContain(PRODUCT_IMMUTABLE_FIELDS[field]);
      }
    });

    it('PUT com o corpo completo passa; PUT com `code` falha com o motivo', async () => {
      const ok = await bodyPipe().transform(
        {
          name: 'Aurum X',
          slug: 'aurum-x',
          description: null,
          machinesAllowed: 4,
          platforms: ['web', 'windows'],
          deliveryMode: 'HYBRID',
        },
        PUT_META,
      );
      expect((ok as ReplaceProductDto).deliveryMode).toBe('HYBRID');
      expect((ok as ReplaceProductDto).description).toBeNull();

      await expect(
        bodyPipe().transform({ name: 'ok', code: 'NOVO' }, PUT_META),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('validação fail-closed no pipe: plataforma/deliveryMode/slug/machines fora da faixa', async () => {
      await expect(bodyPipe().transform({ platforms: ['Windows'] }, PATCH_META)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(bodyPipe().transform({ platforms: ['android'] }, PATCH_META)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        bodyPipe().transform({ deliveryMode: 'STREAMING' }, PATCH_META),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(bodyPipe().transform({ slug: 'Aurum Pro' }, PATCH_META)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      for (const machinesAllowed of [0, 101, 2.5]) {
        await expect(
          bodyPipe().transform({ machinesAllowed }, PATCH_META),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
    });

    it('campo fora do catálogo é barrado pelo forbidNonWhitelisted', async () => {
      await expect(
        bodyPipe().transform({ name: 'ok', tags: ['a'] }, PATCH_META),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
