import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res, UseGuards } from "@nestjs/common";
import { documentAttachSchema, documentListQuerySchema, documentUploadQuerySchema, type DocumentExtractionResult, type DocumentInfo } from "@hv/contracts";
import type { Response } from "express";
import { ApiError, parseBody } from "../../common/api-error.js";
import { parseId } from "../../common/tenant-db.js";
import { Auth, SessionGuard, type AuthContext } from "../identity/index.js";
import { DocumentsService } from "./documents.service.js";

@Controller("documents")
@UseGuards(SessionGuard)
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  /** The file is the raw body, sent as application/octet-stream; everything else is in the query. */
  @Post("upload")
  upload(@Auth() auth: AuthContext, @Query() query: Record<string, string>, @Body() body: unknown): Promise<DocumentInfo> {
    if (!Buffer.isBuffer(body)) throw new ApiError("validation_failed", ["file"]);
    return this.documents.upload(auth.tenantId, parseBody(documentUploadQuerySchema, query), new Uint8Array(body));
  }

  @Get()
  list(@Auth() auth: AuthContext, @Query() query: Record<string, string>): Promise<DocumentInfo[]> {
    return this.documents.list(auth.tenantId, parseBody(documentListQuerySchema, query));
  }

  /** Always as a download; the browser never renders an uploaded file in our origin. */
  @Get(":id/content")
  async content(@Auth() auth: AuthContext, @Param("id") id: string, @Res() res: Response): Promise<void> {
    const { info, bytes } = await this.documents.content(auth.tenantId, parseId(id));
    res.setHeader("Content-Type", info.contentType);
    res.setHeader("Content-Length", String(bytes.length));
    const safeAscii =
      info.fileName
        .replace(/[^\x20-\x7E]/g, "_")
        .replace(/["\\;]/g, "_")
        .trim() || "document";
    const encodedUtf8 = encodeURIComponent(info.fileName).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
    res.setHeader("Content-Disposition", `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodedUtf8}`);
    res.end(Buffer.from(bytes));
  }

  @Post(":id/attach")
  @HttpCode(200)
  attach(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown): Promise<DocumentInfo> {
    return this.documents.attach(auth.tenantId, parseId(id), parseBody(documentAttachSchema, body).expenseId);
  }

  @Post(":id/extract")
  @HttpCode(200)
  extract(@Auth() auth: AuthContext, @Param("id") id: string): Promise<DocumentExtractionResult> {
    return this.documents.extract(auth.tenantId, parseId(id));
  }

  @Delete(":id")
  @HttpCode(204)
  delete(@Auth() auth: AuthContext, @Param("id") id: string): Promise<void> {
    return this.documents.delete(auth.tenantId, parseId(id));
  }
}
