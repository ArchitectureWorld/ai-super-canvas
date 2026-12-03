import { randomUUID } from 'node:crypto';

import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { assertDisposableTestDatabase } from '../testing/disposable-test-database';

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for Family identity integration tests');
}

assertDisposableTestDatabase(databaseUrl);

const sql = postgres(databaseUrl, { max: 2 });

afterAll(async () => {
  await sql.end();
});

async function insertAccount(input: {
  authSubject: string;
  familyPersonRef?: string;
  familyRef?: string;
  familyDisplayName?: string;
  familyRole?: string;
  familyContextVersion?: number | string;
  familyStatus?: string;
}): Promise<void> {
  await sql`
    INSERT INTO accounts (
      id, auth_subject, display_name,
      family_person_ref, family_ref, family_display_name,
      family_role, family_context_version, family_status
    ) VALUES (
      ${randomUUID()}, ${input.authSubject}, 'Family projection fixture',
      ${input.familyPersonRef ?? null}, ${input.familyRef ?? null},
      ${input.familyDisplayName ?? null}, ${input.familyRole ?? null},
      ${input.familyContextVersion ?? null}::bigint, ${input.familyStatus ?? null}
    )
  `;
}

function completeProjection(authSubject: string, familyPersonRef: string) {
  return {
    authSubject,
    familyPersonRef,
    familyRef: 'family:integration',
    familyDisplayName: 'Integration Family',
    familyRole: 'owner',
    familyContextVersion: 7,
    familyStatus: 'active',
  };
}

describe('Family Person account projection migration', () => {
  it('preserves all-null legacy rows and accepts one complete active projection', async () => {
    const marker = randomUUID();
    const legacySubject = `legacy:${marker}`;
    const familySubject = `family:${marker}`;
    try {
      await insertAccount({ authSubject: legacySubject });
      await insertAccount(completeProjection(familySubject, `person:${marker}`));

      const rows = await sql<{
        auth_subject: string;
        family_person_ref: string | null;
        family_context_version: string | null;
        family_status: string | null;
      }[]>`
        SELECT auth_subject, family_person_ref, family_context_version, family_status
        FROM accounts WHERE auth_subject IN (${legacySubject}, ${familySubject})
        ORDER BY auth_subject
      `;
      expect(rows).toEqual([
        {
          auth_subject: familySubject,
          family_person_ref: `person:${marker}`,
          family_context_version: '7',
          family_status: 'active',
        },
        {
          auth_subject: legacySubject,
          family_person_ref: null,
          family_context_version: null,
          family_status: null,
        },
      ].sort((left, right) => left.auth_subject.localeCompare(right.auth_subject)));
    } finally {
      await sql`DELETE FROM accounts WHERE auth_subject IN (${legacySubject}, ${familySubject})`;
    }
  });

  it('rejects duplicate Person refs, partial/inactive projections, and unsafe versions', async () => {
    const marker = randomUUID();
    const personRef = `person:${marker}`;
    const subjects = Array.from({ length: 7 }, (_, index) => `invalid:${marker}:${index}`);
    try {
      await insertAccount(completeProjection(subjects[0]!, personRef));

      await expect(insertAccount(completeProjection(subjects[1]!, personRef)))
        .rejects.toMatchObject({ code: '23505' });
      await expect(insertAccount({
        authSubject: subjects[2]!,
        familyPersonRef: `person:${marker}:partial`,
        familyRef: 'family:integration',
        familyDisplayName: 'Integration Family',
        familyContextVersion: 7,
        familyStatus: 'active',
      })).rejects.toMatchObject({ code: '23514' });
      await expect(insertAccount({
        ...completeProjection(subjects[3]!, `person:${marker}:inactive`),
        familyStatus: 'inactive',
      })).rejects.toMatchObject({ code: '23514' });
      await expect(insertAccount({
        ...completeProjection(subjects[4]!, `person:${marker}:zero`),
        familyContextVersion: 0,
      })).rejects.toMatchObject({ code: '23514' });
      await expect(insertAccount({
        ...completeProjection(subjects[5]!, `person:${marker}:negative`),
        familyContextVersion: -1,
      })).rejects.toMatchObject({ code: '23514' });
      await expect(insertAccount({
        ...completeProjection(subjects[6]!, `person:${marker}:unsafe`),
        familyContextVersion: '9007199254740992',
      })).rejects.toMatchObject({ code: '23514' });
    } finally {
      await sql`DELETE FROM accounts WHERE auth_subject LIKE ${`invalid:${marker}:%`}`;
    }
  });
});
