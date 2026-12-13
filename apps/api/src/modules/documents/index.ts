import { Module } from "@nestjs/common";
import { createDocumentExtractor, createFileStorage } from "@hv/integrations";
import { APP_CONFIG, type AppConfig } from "../../common/config.js";
import { IdentityModule } from "../identity/index.js";
import { DocumentsController } from "./documents.controller.js";
import { DOCUMENT_EXTRACTOR, DocumentsService, FILE_STORAGE } from "./documents.service.js";

export { DOCUMENT_EXTRACTOR, DocumentsService, FILE_STORAGE } from "./documents.service.js";

@Module({
  imports: [IdentityModule],
  controllers: [DocumentsController],
  providers: [
    DocumentsService,
    { provide: FILE_STORAGE, inject: [APP_CONFIG], useFactory: (config: AppConfig) => createFileStorage(config.fileStorage) },
    {
      provide: DOCUMENT_EXTRACTOR,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => createDocumentExtractor(config.documentExtractionProvider ?? "none"),
    },
  ],
  exports: [DocumentsService],
})
export class DocumentsModule {}
