import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res, UseGuards } from "@nestjs/common";
import {
  emailChangeSchema,
  localeChangeSchema,
  loginRequestSchema,
  oauthCallbackRequestSchema,
  oauthProviderSchema,
  oauthStartRequestSchema,
  passwordChangeSchema,
  registerRequestSchema,
  secondFactorConfirmSchema,
  totpEnableRequestSchema,
  totpSetupRequestSchema,
  type MeResponse,
  type OAuthCallbackResponse,
  type OAuthProvidersResponse,
  type OAuthStartResponse,
  type RecoveryCodesResponse,
  type TotpSetupResponse,
} from "@hv/contracts";
import type { Request, Response } from "express";
import { ApiError, parseBody } from "../../common/api-error.js";
import { APP_CONFIG, type AppConfig } from "../../common/config.js";
import { RateLimiter } from "../../common/rate-limit.js";
import { IdentityService, type AuthContext, type NewSession } from "./identity.service.js";
import { Auth, SESSION_COOKIE, SessionGuard, type AuthenticatedRequest } from "./session.guard.js";

@Controller("auth")
export class IdentityController {
  constructor(
    private readonly identity: IdentityService,
    private readonly limiter: RateLimiter,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post("register")
  async register(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.limiter.hit("register", clientOf(req));
    this.setCookie(res, await this.identity.register(parseBody(registerRequestSchema, body)));
  }

  @Post("login")
  @HttpCode(204)
  async login(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.limiter.hit("credentials", clientOf(req));
    this.setCookie(res, await this.identity.login(parseBody(loginRequestSchema, body)));
  }

  @Post("password")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async changePassword(@Req() req: AuthenticatedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.limiter.hit("credentials", clientOf(req));
    const { currentPassword, newPassword, ...factor } = parseBody(passwordChangeSchema, body);
    this.setCookie(res, await this.identity.changePassword(req.auth!, currentPassword, newPassword, factor));
  }

  @Post("email")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async changeEmail(@Req() req: AuthenticatedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.limiter.hit("credentials", clientOf(req));
    const { password, email, ...factor } = parseBody(emailChangeSchema, body);
    this.setCookie(res, await this.identity.changeEmail(req.auth!, password, email, factor));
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

  @Post("locale")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async setLocale(@Auth() auth: AuthContext, @Body() body: unknown): Promise<void> {
    await this.identity.setLocale(auth, parseBody(localeChangeSchema, body).locale);
  }

  @Post("totp/setup")
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async setupTotp(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<TotpSetupResponse> {
    await this.limiter.hit("credentials", clientOf(req));
    return this.identity.setupTotp(req.auth!, parseBody(totpSetupRequestSchema, body).password);
  }

  /** Returns the recovery codes; they are shown only this once. */
  @Post("totp/enable")
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async enableTotp(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<RecoveryCodesResponse> {
    await this.limiter.hit("credentials", clientOf(req));
    return this.identity.enableTotp(req.auth!, req.sessionToken!, parseBody(totpEnableRequestSchema, body).code);
  }

  @Post("totp/disable")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async disableTotp(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    await this.limiter.hit("credentials", clientOf(req));
    const { password, ...factor } = parseBody(secondFactorConfirmSchema, body);
    await this.identity.disableTotp(req.auth!, req.sessionToken!, password, factor);
  }

  @Post("totp/recovery-codes")
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async regenerateRecoveryCodes(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<RecoveryCodesResponse> {
    await this.limiter.hit("credentials", clientOf(req));
    const { password, ...factor } = parseBody(secondFactorConfirmSchema, body);
    return this.identity.regenerateRecoveryCodes(req.auth!, req.sessionToken!, password, factor);
  }

  @Get("oauth/providers")
  oauthProviders(): OAuthProvidersResponse {
    return { providers: this.identity.configuredOAuthProviders() };
  }

  @Post("oauth/:provider/start")
  @HttpCode(200)
  async oauthStart(@Param("provider") rawProvider: string, @Req() req: Request, @Body() body: unknown): Promise<OAuthStartResponse> {
    await this.limiter.hit("credentials", clientOf(req));
    const provider = parseBody(oauthProviderSchema, rawProvider);
    const input = parseBody(oauthStartRequestSchema, body);
    let linkUserId: string | undefined;
    if (input.link) {
      const token = readCookie(req.headers.cookie, SESSION_COOKIE);
      const auth = token ? await this.identity.resolveSession(token) : null;
      if (!auth) throw new ApiError("unauthenticated");
      linkUserId = auth.userId;
    }
    return this.identity.startOAuth(provider, input, linkUserId);
  }

  @Post("oauth/:provider/callback")
  @HttpCode(200)
  async oauthCallback(
    @Param("provider") rawProvider: string,
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OAuthCallbackResponse> {
    await this.limiter.hit("credentials", clientOf(req));
    const provider = parseBody(oauthProviderSchema, rawProvider);
    const result = await this.identity.completeOAuth(provider, parseBody(oauthCallbackRequestSchema, body));
    if (result.session) this.setCookie(res, result.session);
    return { linked: result.linked };
  }

  @Delete("oauth/:provider")
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async unlinkOAuth(@Param("provider") rawProvider: string, @Auth() auth: AuthContext): Promise<void> {
    const provider = parseBody(oauthProviderSchema, rawProvider);
    await this.identity.unlinkOAuth(auth, provider);
  }

  private setCookie(res: Response, session: NewSession): void {
    const attributes = [`${SESSION_COOKIE}=${session.token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${session.maxAgeSeconds}`];
    if (this.config.cookieSecure) attributes.push("Secure");
    res.setHeader("Set-Cookie", attributes.join("; "));
  }
}

/** The client's address; behind a trusted proxy taken from X-Forwarded-For (see TRUST_PROXY). */
function clientOf(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}
