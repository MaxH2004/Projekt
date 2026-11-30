import { AsyncLocalStorage } from "node:async_hooks";
import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from "@nestjs/common";
import { Observable } from "rxjs";

/** Who is acting in the current request; read by TenantDb for the audit log. */
export interface RequestActor {
  readonly userId: string | null;
}

const storage = new AsyncLocalStorage<RequestActor>();

export function currentActor(): RequestActor | undefined {
  return storage.getStore();
}

/** Runs every handler with the user that SessionGuard attached to the request (if any). */
@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const auth = context.switchToHttp().getRequest<{ auth?: { userId: string } }>().auth;
    const actor: RequestActor = { userId: auth?.userId ?? null };
    return new Observable((subscriber) => storage.run(actor, () => next.handle().subscribe(subscriber)));
  }
}
