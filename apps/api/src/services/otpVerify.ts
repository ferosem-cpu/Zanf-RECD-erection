/**
 * One-time-code check with an attempt cap: after MAX_OTP_ATTEMPTS wrong guesses every live code of that user
 * is dead (a new one must be requested). A code can be used once, even by two requests at the same moment.
 */
export const MAX_OTP_ATTEMPTS = 5;

export interface OtpDb {
  otpCode: {
    findFirst(args: any): Promise<{ id: string } | null>;
    updateMany(args: any): Promise<{ count: number }>;
  };
}

export async function consumeOtp(db: OtpDb, userId: string, code: string, now: Date = new Date()): Promise<boolean> {
  const live = { userId, consumedAt: null, expiresAt: { gt: now } };
  const match = await db.otpCode.findFirst({
    where: { ...live, code, failedAttempts: { lt: MAX_OTP_ATTEMPTS } },
    orderBy: { createdAt: "desc" },
  });
  if (!match) {
    await db.otpCode.updateMany({ where: live, data: { failedAttempts: { increment: 1 } } });
    return false;
  }
  const used = await db.otpCode.updateMany({ where: { id: match.id, consumedAt: null }, data: { consumedAt: now } });
  return used.count === 1;
}
