import { Module } from '@nestjs/common';
import { FeaturesController } from './features.controller';
import { PlansController } from './plans.controller';
import { FeaturesService, PlansService } from './plans.service';
import {
  ProductImageFileController,
  ProductImagesController,
} from './product-images.controller';
import { ProductImagesService } from './product-images.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

// Fase 2 — Products base. Escrita admin via RBAC real (RolesGuard + @Roles('STAFF_ADMIN') + MFA).
// Persistência: PrismaService/SQLite (schema único); sem pool próprio.
// Galeria em disco: bytes em PRODUCT_IMAGES_DIR (fora do repo), metadados
// em `ProductsProductImage`.
@Module({
  controllers: [
    ProductsController,
    ProductImagesController,
    ProductImageFileController,
    PlansController,
    FeaturesController,
  ],
  providers: [ProductsService, ProductImagesService, PlansService, FeaturesService],
})
export class ProductsModule {}
