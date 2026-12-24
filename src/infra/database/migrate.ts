import { readdir, readFile } from 'node:fs/promises';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, pool } from './connection.js';

const INIT_DIR = 'infra/postgres/init';

// Localmente o próprio Postgres executa os scripts de init em um volume novo.
// Um banco gerenciado não faz isso, então eles são aplicados aqui, tudo ou
// nada, somente quando o esquema ainda não existe.
async function applyBaseSchema(): Promise<void> {
    const client = await pool.connect();
    try {
        const { rows } = await client.query<{ present: boolean }>(
            "SELECT to_regclass('public.cliente') IS NOT NULL AS present",
        );
        if (rows[0]?.present) return;

        const files = (await readdir(INIT_DIR))
            .filter((file) => file.endsWith('.sql'))
            .sort();
        await client.query('BEGIN');
        for (const file of files) {
            const script = await readFile(`${INIT_DIR}/${file}`, 'utf8');
            // Sem os BEGIN/COMMIT de cada script, para haver uma só transação.
            await client.query(script.replace(/^(BEGIN|COMMIT);\s*$/gm, ''));
        }
        await client.query('COMMIT');
        console.log('Base schema applied.');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

// Aplica as migrações de ./drizzle usando apenas dependências de produção,
// para rodar no container sem o drizzle-kit.
try {
    await applyBaseSchema();
    await migrate(db, { migrationsFolder: 'drizzle' });
    console.log('Database migrations applied.');
} finally {
    await pool.end();
}
