CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TYPE project_status AS ENUM ('active','archived');
CREATE TYPE source_type AS ENUM ('text','pdf','docx','txt','audio','video','url');
CREATE TYPE processing_status AS ENUM ('queued','processing','completed','failed','cancelled','needs_review');
CREATE TYPE platform_type AS ENUM ('telegram','vk','video');
CREATE TYPE content_status AS ENUM ('draft','edited','approved','archived');

CREATE TABLE users (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 email VARCHAR(320) NOT NULL UNIQUE,
 auth_provider_id VARCHAR(255) UNIQUE,
 status VARCHAR(30) NOT NULL DEFAULT 'active',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE subscriptions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
 plan VARCHAR(30) NOT NULL DEFAULT 'free',
 status VARCHAR(30) NOT NULL DEFAULT 'active',
 started_at TIMESTAMPTZ,
 expires_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE brand_profiles (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
 niche VARCHAR(160), audience TEXT, tone VARCHAR(80),
 writing_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
 forbidden_phrases JSONB NOT NULL DEFAULT '[]'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE projects (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title VARCHAR(240) NOT NULL,
 status project_status NOT NULL DEFAULT 'active',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_projects_user_created ON projects(user_id, created_at DESC);
CREATE TABLE source_materials (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 type source_type NOT NULL,
 original_filename VARCHAR(255),
 storage_key TEXT,
 extracted_text TEXT,
 processing_status processing_status NOT NULL DEFAULT 'queued',
 metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sources_project_created ON source_materials(project_id, created_at DESC);
CREATE TABLE material_analyses (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 source_id UUID NOT NULL REFERENCES source_materials(id) ON DELETE CASCADE,
 version INTEGER NOT NULL DEFAULT 1,
 summary TEXT,
 key_points JSONB NOT NULL DEFAULT '[]'::jsonb,
 facts JSONB NOT NULL DEFAULT '[]'::jsonb,
 quotes JSONB NOT NULL DEFAULT '[]'::jsonb,
 audience_hypotheses JSONB NOT NULL DEFAULT '[]'::jsonb,
 content_angles JSONB NOT NULL DEFAULT '[]'::jsonb,
 uncertainties JSONB NOT NULL DEFAULT '[]'::jsonb,
 raw_result JSONB,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(source_id, version)
);
CREATE TABLE generations (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 source_id UUID NOT NULL REFERENCES source_materials(id) ON DELETE CASCADE,
 status processing_status NOT NULL DEFAULT 'queued',
 provider VARCHAR(100), model VARCHAR(150), prompt_version VARCHAR(80),
 idempotency_key VARCHAR(160) NOT NULL,
 tokens_input INTEGER NOT NULL DEFAULT 0 CHECK(tokens_input >= 0),
 tokens_output INTEGER NOT NULL DEFAULT 0 CHECK(tokens_output >= 0),
 estimated_cost NUMERIC(12,6) NOT NULL DEFAULT 0 CHECK(estimated_cost >= 0),
 error_code VARCHAR(100),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 completed_at TIMESTAMPTZ,
 UNIQUE(project_id, idempotency_key)
);
CREATE INDEX idx_generations_project_created ON generations(project_id, created_at DESC);
CREATE TABLE generated_contents (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 generation_id UUID NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
 platform platform_type NOT NULL,
 content_type VARCHAR(80) NOT NULL,
 title TEXT, body TEXT NOT NULL,
 metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
 source_points JSONB NOT NULL DEFAULT '[]'::jsonb,
 status content_status NOT NULL DEFAULT 'draft',
 version INTEGER NOT NULL DEFAULT 1,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_contents_generation_platform ON generated_contents(generation_id, platform);
CREATE TABLE usage_logs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 generation_id UUID REFERENCES generations(id) ON DELETE SET NULL,
 operation VARCHAR(80) NOT NULL,
 units INTEGER NOT NULL DEFAULT 1 CHECK(units >= 0),
 status VARCHAR(30) NOT NULL DEFAULT 'committed',
 estimated_cost NUMERIC(12,6) NOT NULL DEFAULT 0 CHECK(estimated_cost >= 0),
 metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_usage_user_created ON usage_logs(user_id, created_at DESC);

-- Важно: каждый серверный запрос обязан проверять владельца проекта.
-- UUID не является механизмом авторизации.
