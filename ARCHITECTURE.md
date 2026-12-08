# Архитектура

## Подход

Модульный монолит для MVP, без микросервисов. Web-приложение +
worker-процесс + PostgreSQL + приватное файловое хранилище.

## Стек

-   Next.js App Router + TypeScript
-   Tailwind CSS + shadcn/ui
-   PostgreSQL
-   Prisma или Drizzle (выбрать один)
-   Auth.js или Supabase Auth после проверки региона/условий обработки
-   Python worker для извлечения текста и мультимедиа
-   AI provider adapter
-   PostgreSQL-backed job queue

## Модули

Web: Landing, Auth, Dashboard, Projects, Upload, Generation Settings,
Results Editor, Usage, Account. Backend: Auth, Project, SourceMaterial,
Extraction, Analysis, Generation, Export, Usage. Worker: PDF/DOCX
extraction, transcription (P1), analysis, platform generation, QA,
export.

## Поток

Upload → server validation → private storage → source record →
extraction → analysis → platform generation → quality check → save →
editor/export.

## AI Adapter

``` ts
export interface AIProvider {
  analyze(input: AnalyzeInput): Promise<AnalysisResult>;
  generate(input: GenerateInput): Promise<GeneratedPackage>;
}
```

Выбор провайдера через серверную конфигурацию. Не передавать ключи в
браузер.

## Статусы

queued → processing → completed; дополнительные: failed, cancelled,
needs_review. Использовать idempotency key. Повторный запрос не должен
списывать квоту второй раз.

## Надёжность

Ограничивать параллельные задачи, число повторов и время выполнения.
Повторять только временные ошибки. Возвращать квоту при подтверждённой
системной ошибке. Не запускать бесконечные repair loops.

## URL/SSRF

URL-fetching выключен до блокировки private/reserved IP, проверки DNS и
каждого redirect, ограничения размера/времени и запрета доступа к
metadata endpoints.

## Production

Для российских персональных данных отдельно проверить требования
локализации и трансграничной передачи. Не считать бесплатный зарубежный
хостинг автоматически пригодным для коммерческого запуска в РФ.
