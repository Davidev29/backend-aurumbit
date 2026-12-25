import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';

@Injectable()
export class AdminStubGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest() as { headers?: Record<string, unknown> };
    const role = req.headers?.['x-role'];
    if (role !== 'admin') {
      throw new ForbiddenException(
        'Acesso restrito a administradores (controle temporário: envie o cabeçalho x-role: admin).',
      );
    }
    return true;
  }
}
