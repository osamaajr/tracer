import { z } from "zod";

export const purchaseParamsSchema = z.object({
  purchaseId: z.string().min(1),
});

export const monitoringSettingsSchema = z.object({
  enabled: z.boolean(),
});
