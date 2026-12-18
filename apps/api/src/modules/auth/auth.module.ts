import { Module } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AuthController } from './auth.controller';
import { AUTH_REPOSITORY, IAuthRepository, InMemoryAuthRepository, PrismaAuthRepository } from './auth.repository';
import { assertMfaEncKeyConfig, AuthService } from './auth.service';
import { JwtAuthGuard, SessionGuard } from './guards';
import { AuthRateLimitGuard } from './rate-limit';

function buildRepository(prisma: PrismaService): IAuthRepository {
  // Testes/CI sem banco: AUTH_REPO=memory. Padrão: Prisma/SQLite.
  if (process.env.AUTH_REPO === 'memory') return new InMemoryAuthRepository();
  return new PrismaAuthRepository(prisma);
}

const repositoryProvider = {
  provide: AUTH_REPOSITORY,
  useFactory: (prisma: PrismaService) => buildRepository(prisma),
  inject: [PrismaService],
};

const authServiceProvider = {
  provide: AuthService,
  useFactory: (repo: IAuthRepository) => {
    // D2-3(a): em produção o segredo TOTP exige chave dedicada (fail-fast).
    assertMfaEncKeyConfig();
    return new AuthService(repo, {
      jwtSecret: process.env.AUTH_JWT_SECRET ?? process.env.JWT_SECRET ?? 'dev-only-insecure-secret',
    });
  },
  inject: [AUTH_REPOSITORY],
};

@Module({
  controllers: [AuthController],
  providers: [repositoryProvider, authServiceProvider, JwtAuthGuard, SessionGuard, AuthRateLimitGuard],
  exports: [AuthService, AUTH_REPOSITORY],
})
export class AuthModule {}
