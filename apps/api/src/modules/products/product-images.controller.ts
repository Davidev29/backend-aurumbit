import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  Controller,
  Delete,
  ExceptionFilter,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { createReadStream } from 'node:fs';
import type { Request, Response } from 'express';
import { RequireMfa, Roles } from '../../common/decorators';
import { RolesGuard } from '../../common/guards/roles.guard';
import {
  MAX_MEDIA_BYTES,
  ProductImagesService,
  type UploadedImageFile,
} from './product-images.service';

/** Multer `limits` estoura como MulterError (500 default) — mapeia p/ 400. */
@Catch()
export class ImageUploadExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const code = (exception as { code?: string } | null)?.code;
    if (code === 'LIMIT_FILE_SIZE' || code === 'LIMIT_UNEXPECTED_FILE') {
      const res = host.switchToHttp().getResponse<Response>();
      res.status(400).json({
        message:
          code === 'LIMIT_FILE_SIZE'
            ? 'mídia excede o limite (5MB imagem / 50MB vídeo)'
            : 'apenas um arquivo (campo "file")',
        code: 'BAD_REQUEST',
      });
      return;
    }
    throw exception;
  }
}

// Upload: multipart campo "file", image/* ou video/* (multer memory; imagem
// até 5MB, vídeo até 50MB; o service grava em PRODUCT_IMAGES_DIR com
// filename `uuid+ext`).
@Controller('products')
export class ProductImagesController {
  constructor(private readonly images: ProductImagesService) {}

  @Post(':code/images')
  @HttpCode(201)
  @Roles('STAFF_ADMIN')
  @RequireMfa()
  @UseFilters(new ImageUploadExceptionFilter())
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_MEDIA_BYTES, files: 1 },
      fileFilter: (_req, file, cb) => {
        const mime = String(file?.mimetype ?? '').toLowerCase();
        if (!mime.startsWith('image/') && !mime.startsWith('video/')) {
          cb(new BadRequestException('apenas image/* ou video/* (campo "file")'), false);
          return;
        }
        cb(null, true);
      },
    }),
  )
  upload(@Param('code') code: string, @UploadedFile() file?: UploadedImageFile) {
    if (!file || file.buffer === undefined) {
      throw new BadRequestException('arquivo ausente (campo "file")');
    }
    return this.images.saveMedia(code, file);
  }

  @Get(':code/images')
  list(@Param('code') code: string) {
    return this.images.listImages(code);
  }

  @Delete(':code/images/:id')
  @Roles('STAFF_ADMIN')
  @RequireMfa()
  remove(@Param('code') code: string, @Param('id') id: string) {
    return this.images.removeImage(code, id);
  }
}

// Stream público dos bytes (`GET /v1/product-images/:filename`).
// Content-Type/Length do metadado + `Cache-Control: public, max-age=86400`.
// Suporta `Range` (206) — obrigatório p/ seek de vídeo no player.
@Controller('product-images')
export class ProductImageFileController {
  constructor(private readonly images: ProductImagesService) {}

  @Get(':filename')
  @Header('Cache-Control', 'public, max-age=86400')
  async stream(
    @Param('filename') filename: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { absPath, mime, size } = await this.images.openMediaFile(filename);
    res.setHeader('Content-Type', mime);
    res.setHeader('Accept-Ranges', 'bytes');

    const range = req.headers.range;
    if (typeof range === 'string') {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (match) {
        const [, rawStart, rawEnd] = match;
        let start = rawStart ? Number(rawStart) : NaN;
        let end = rawEnd ? Number(rawEnd) : NaN;
        if (Number.isNaN(start) && !Number.isNaN(end)) {
          // `bytes=-N`: últimos N bytes.
          start = Math.max(0, size - end);
          end = size - 1;
        } else {
          if (Number.isNaN(start)) start = 0;
          if (Number.isNaN(end)) end = size - 1;
        }
        if (start >= size || start > end) {
          res.status(416).setHeader('Content-Range', `bytes */${size}`);
          res.end();
          return;
        }
        end = Math.min(end, size - 1);
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
        res.setHeader('Content-Length', String(end - start + 1));
        createReadStream(absPath, { start, end })
          .on('error', () => {
            if (!res.headersSent) res.status(404).end();
            else res.end();
          })
          .pipe(res);
        return;
      }
    }

    res.setHeader('Content-Length', String(size));
    createReadStream(absPath)
      .on('error', () => {
        if (!res.headersSent) res.status(404).end();
        else res.end();
      })
      .pipe(res);
  }
}
