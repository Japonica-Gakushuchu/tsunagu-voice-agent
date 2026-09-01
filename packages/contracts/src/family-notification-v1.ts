import { z } from "zod";

export const familyNotificationV1Schema = z.object({
  eventId: z.string().uuid(),
  eventType: z.literal("family.notification.created.v1"),
  subjectId: z.string().min(1).max(128),
  conversationId: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  status: z.enum(["pending", "delivered"]),
  createdAt: z.string().datetime(),
  deliveredAt: z.string().datetime().nullable(),
});

export type FamilyNotificationV1 = z.infer<typeof familyNotificationV1Schema>;
