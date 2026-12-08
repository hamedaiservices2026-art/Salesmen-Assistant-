-- The Kinza total line (no category, no size, in cases) is the sum of the beverage sizes. Migration
-- 0021 matched it by code `kinza`; a line created later with another code is matched by its name,
-- only where its company has beverage lines in cases to sum. An admin can still turn it off.
UPDATE "target_lines" AS t SET "sum_of_group" = 'beverage'
WHERE t."sum_of_group" IS NULL
  AND t."kind" = 'sales' AND t."unit" = 'cases'
  AND t."group_code" IS NULL AND t."size_ml" IS NULL
  AND (btrim(t."name_ar") IN ('كينزا', 'كنزة', 'كينزه', 'مجموع كينزا', 'اجمالي كينزا', 'إجمالي كينزا')
       OR lower(btrim(t."name_en")) IN ('kinza', 'total kinza', 'kinza total'))
  AND EXISTS (
    SELECT 1 FROM "target_lines" p
    WHERE p."company_id" = t."company_id" AND p."id" <> t."id" AND p."kind" = 'sales' AND p."unit" = 'cases'
      AND p."group_code" = 'beverage' AND p."sum_of_group" IS NULL
  );
