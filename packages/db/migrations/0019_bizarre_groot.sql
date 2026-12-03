CREATE TABLE "workbench_commands" (
	"family_ref" text NOT NULL,
	"person_ref" text NOT NULL,
	"command_key" text NOT NULL,
	"payload_canonical" text NOT NULL,
	"phase" text NOT NULL,
	"work_ref" text,
	"result" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workbench_commands_family_ref_person_ref_command_key_pk" PRIMARY KEY("family_ref","person_ref","command_key"),
	CONSTRAINT "workbench_commands_phase_check" CHECK ("workbench_commands"."phase" IN ('creating_work','work_known','done','uncertain'))
);
