const { config } = require("dotenv");
config({ path: ".env.local" });
config();
const postgres = require("postgres");

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const sqlClient = postgres(connectionString, { max: 1, connect_timeout: 10 });

async function main() {
  try {
    // Check unique constraints via pg_constraint
    const constraints = await sqlClient`
      SELECT 
        c.conname AS constraint_name,
        c.conrelid::regclass AS table_name,
        array_agg(a.attname ORDER BY x.i) AS columns,
        CASE c.contype
          WHEN 'u' THEN 'UNIQUE'
          WHEN 'p' THEN 'PRIMARY KEY'
          WHEN 'f' THEN 'FOREIGN KEY'
          WHEN 'c' THEN 'CHECK'
        END AS constraint_type
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS x(attnum, i) ON true
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = x.attnum
      WHERE n.nspname = 'public'
        AND t.relname LIKE 'ai_provider_%'
        AND c.contype IN ('u', 'p', 'f', 'c')
      GROUP BY c.conname, c.conrelid, c.contype
      ORDER BY c.conrelid::regclass::text, c.contype, c.conname
    `;
    console.log("All constraints on AI Provider tables:");
    constraints.forEach(c => {
      console.log(`  ${c.table_name}: ${c.constraint_name} [${c.constraint_type}] (${c.columns.join(', ')})`);
    });

    console.log("\nDone.");
  } catch (err) {
    console.error("Error:", err.message);
    process.exit(1);
  } finally {
    await sqlClient.end();
  }
}

main();
