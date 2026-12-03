ALTER TABLE "accounts"
  ADD COLUMN "family_person_ref" text,
  ADD COLUMN "family_ref" text,
  ADD COLUMN "family_display_name" text,
  ADD COLUMN "family_role" text,
  ADD COLUMN "family_context_version" bigint,
  ADD COLUMN "family_status" text;
--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_family_person_ref_unique"
  ON "accounts" USING btree ("family_person_ref")
  WHERE "family_person_ref" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "accounts"
  ADD CONSTRAINT "accounts_family_projection_complete"
  CHECK (
    (
      "family_person_ref" IS NULL
      AND "family_ref" IS NULL
      AND "family_display_name" IS NULL
      AND "family_role" IS NULL
      AND "family_context_version" IS NULL
      AND "family_status" IS NULL
    )
    OR
    (
      "family_person_ref" IS NOT NULL
      AND "family_ref" IS NOT NULL
      AND "family_display_name" IS NOT NULL
      AND "family_role" IS NOT NULL
      AND "family_context_version" IS NOT NULL
      AND "family_status" = 'active'
      AND "family_context_version" > 0
      AND "family_context_version" <= 9007199254740991
    )
  );
