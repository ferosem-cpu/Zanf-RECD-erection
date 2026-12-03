import { WORK_ORDER_STATUS } from "@recd/shared";

/** The only status moves a vendor can make on its job. Vendors cannot cancel, reopen or skip. */
export const VENDOR_MOVES: Record<string, string> = {
  [WORK_ORDER_STATUS.ASSIGNED]: WORK_ORDER_STATUS.IN_PROGRESS,
  [WORK_ORDER_STATUS.IN_PROGRESS]: WORK_ORDER_STATUS.COMPLETED,
};
