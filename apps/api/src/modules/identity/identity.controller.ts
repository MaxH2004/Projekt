import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UseGuards } from "@nestjs/common";
import {
  loginRequestSchema,
  recoveryCodesRequestSchema,
  registerRequestSchema,
  totpDisableRequestSchema,
  totpEnableRequestSchema,
  type MeResponse,
  type RecoveryCodesResponse,
  type TotpSetupResponse,
} from "@hv/contracts";
import type { Request, Response } from "express";
import { parseBody } from "../../common/api-error.js";
import { APP_CONFIG, type AppConfig } from "../../common/config.js";
import { IdentityService, type AuthContext, type NewSession } from "./identity.service.js";
import { Auth, SESSION_COOKIE, SessionGuard, type AuthenticatedRequest } from "./session.guard.js";

@Controller("auth")
export class IdentityController {
  constructor(
    private readonly identity: IdentityService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post("register")
  async register(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.identity.throttle(clientIp(req));
    this.setCookie(res, await this.identity.register(parseBody(registerRequestSchema, body)));
  }

  @Post("login")
  @HttpCode(204)
  async login(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.identity.throttle(clientIp(req));
    this.setCookie(res, await this.identity.login(parseBody(loginRequestSchema, body)));
  }

  @Post("logout")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async logout(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.identity.logout(req.sessionToken!);
    this.setCookie(res, { token: "", maxAgeSeconds: 0 });
  }

  @Get("me")
  @UseGuards(SessionGuard)
  me(@Auth() auth: AuthContext): Promise<MeResponse> {
    return this.identity.me(auth);
  }

  @Post("totp/setup")
  @HttpCode(200)
  @UseGuards(SessionGuard)
  setupTotp(@Auth() auth: AuthContext): Promise<TotpSetupResponse> {
    return this.identity.setupTotp(auth);
  }

  /** Returns the first recovery codes; they are shown once. */
  @Post("totp/enable")
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async enableTotp(@Req() req: Request, @Auth() auth: AuthContext, @Body() body: unknown): Promise<RecoveryCodesResponse> {
    await this.identity.throttle(clientIp(req));
    return this.identity.enableTotp(auth, parseBody(totpEnableRequestSchema, body).code);
  }

  @Post("totp/recovery-codes")
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async recoveryCodes(@Req() req: Request, @Auth() auth: AuthContext, @Body() body: unknown): Promise<RecoveryCodesResponse> {
    await this.identity.throttle(clientIp(req));
    return this.identity.regenerateRecoveryCodes(auth, parseBody(recoveryCodesRequestSchema, body).code);
  }

  @Post("totp/disable")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async disableTotp(@Req() req: Request, @Auth() auth: AuthContext, @Body() body: unknown): Promise<void> {
    await this.identity.throttle(clientIp(req));
    const input = parseBody(totpDisableRequestSchema, body);
    await this.identity.disableTotp(auth, input.password, input.code);
  }

  private setCookie(res: Response, session: NewSession): void {
    const attributes = [`${SESSION_COOKIE}=${session.token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${session.maxAgeSeconds}`];
    if (this.config.cookieSecure) attributes.push("Secure");
    res.setHeader("Set-Cookie", attributes.join("; "));
  }
}

/** The client address as resolved by Express's `trust proxy` setting (see AppConfig.trustProxy). */
function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}
