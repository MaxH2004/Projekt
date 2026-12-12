import { Controller, Get } from "@nestjs/common";
import { buildOpenApiDocument, type OpenApiDocument } from "../../common/openapi.js";

/** Serves the OpenAPI 3.1 description of all API routes and request schemas. */
@Controller("openapi.json")
export class OpenApiController {
  private readonly document = buildOpenApiDocument();

  @Get()
  get(): OpenApiDocument {
    return this.document;
  }
}
