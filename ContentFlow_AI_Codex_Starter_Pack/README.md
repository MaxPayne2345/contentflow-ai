# ContentFlow AI --- Codex Starter Pack

Русскоязычный SaaS для экспертов и блогеров: один исходный материал
превращается в контент для Telegram, VK и коротких видео.

## MVP

-   P0: аккаунты, проекты, текст/PDF/DOCX, извлечение текста, AI-анализ,
    генерация Telegram/VK/видео, контент-план на 7 дней, редактор,
    TXT/DOCX export, лимиты.
-   P1: аудио/видео-транскрибация, профиль стиля автора.
-   P2: автопубликация, команды, аналитика, генерация изображений.

## Стек приложения

Next.js App Router + TypeScript, Tailwind CSS, PostgreSQL, Drizzle ORM,
Better Auth, Argon2id. Миграции Drizzle в `drizzle/` являются источником
истины для схемы приложения.

## Важные ограничения

Не подключать платный API без согласования. Не включать автопубликацию.
Не делать URL-fetching без SSRF-защиты. Не отправлять
персональные/конфиденциальные данные внешнему AI-провайдеру без правовой
проверки. Секреты --- только на сервере.

## Файлы пакета

-   docs/PRD.md --- требования продукта
-   docs/ARCHITECTURE.md --- архитектура
-   docs/SCREENS.md --- экраны
-   docs/SECURITY.md --- безопасность и юридические контрольные точки
-   database/schema.sql --- стартовая схема PostgreSQL
-   prompts/ --- системные промпты
-   CODEX_TASKS.md --- задачи Codex по порядку
-   .env.example --- пример переменных окружения

## Локальный запуск приложения

Требования: Node.js 20.9+ и Docker Compose.

1. Установите зависимости: `npm install`.
2. Создайте локальный env-файл: `Copy-Item .env.example .env.local` (PowerShell).
3. Сгенерируйте секрет Better Auth командой `node -p "require('node:crypto').randomBytes(32).toString('base64url')"` и задайте его как `BETTER_AUTH_SECRET` в `.env.local`. Не публикуйте и не коммитьте это значение.
4. Запустите PostgreSQL: `docker compose up -d postgres`.
5. Примените миграции: `npm run db:migrate`.
6. Запустите приложение: `npm run dev`.
7. Откройте `http://localhost:3000/sign-up`.

Проверки: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.
Состояние подключения к PostgreSQL отображается в кабинете и доступно по
`/api/health`. Локальные реквизиты из `.env.example` предназначены только
для разработки.

Локальная регистрация доступна без email-провайдера; в development email
verification не требуется. В production регистрация закрыта по умолчанию.
Перед её включением настройте `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` и при
необходимости `SMTP_USER`/`SMTP_PASSWORD`, проверьте доставку подтверждения и
восстановления пароля, затем явно задайте `AUTH_SIGNUP_ENABLED=true`. При
размещении за reverse proxy задайте в `AUTH_TRUSTED_PROXIES` его точные IP/CIDR
и не открывайте приложение в обход этого proxy.
Платный почтовый сервис проектом не подключён.

Сессии и rate limits хранятся в PostgreSQL. Rate limiting использует shared
database storage для нескольких экземпляров приложения. Пользователь и его
личный workspace создаются атомарно PostgreSQL-триггером. Перед production
запуском отдельно проверьте применимые требования к персональным данным и
региону хранения.
