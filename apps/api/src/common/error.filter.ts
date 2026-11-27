import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { redact } from './crypto';

/** Uniform error body; 5xx details are logged (redacted) but never leaked. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private log = new Logger('Errors');
  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    const req = host.switchToHttp().getRequest();
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';
    let code: string | undefined;
    if (e instanceof HttpException) {
      status = e.getStatus();
      const r: any = e.getResponse();
      message = typeof r === 'string' ? r : (r.message ?? e.message);
      code = r?.code;
    } else {
      this.log.error(redact(`${req.method} ${req.url}: ${(e as Error)?.stack ?? e}`));
    }
    res.status(status).json({ statusCode: status, code, message, path: req.url, timestamp: new Date().toISOString() });
  }
}
