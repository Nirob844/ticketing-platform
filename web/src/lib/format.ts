import { BookingStatus } from './types';

export function formatDateTime(
  iso: string | null | undefined,
  timezone = 'Asia/Dhaka',
  dateStyle: 'medium' | 'long' = 'medium',
  timeStyle: 'short' | 'medium' = 'short',
): string {
  if (!iso) return '-';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle,
      timeStyle,
      timeZone: timezone,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function getBookingStatusStyle(
  status: BookingStatus,
  isExpired = false,
): { label: string; classes: string } {
  const effectiveStatus: BookingStatus = status === 'HELD' && isExpired ? 'EXPIRED' : status;

  switch (effectiveStatus) {
    case 'PAID':
      return { label: 'Paid', classes: 'border-boxwood bg-emerald-50 text-boxwood' };
    case 'PARTIALLY_REFUNDED':
      return {
        label: 'Partially refunded',
        classes: 'border-stage-brass bg-amber-50 text-stage-brass',
      };
    case 'HELD':
      return { label: 'Held', classes: 'border-boxwood bg-hall text-boxwood' };
    case 'EXPIRED':
      return { label: 'Expired', classes: 'border-hairline bg-stock text-muted-ink' };
    case 'CANCELLED':
      return { label: 'Cancelled', classes: 'border-punch-rose bg-rose-50 text-punch-rose' };
    case 'PAYMENT_FAILED':
      return {
        label: 'Payment failed',
        classes: 'border-punch-rose bg-rose-50 text-punch-rose',
      };
    case 'LATE_PAYMENT_REFUND_REQUIRED':
      return {
        label: 'Late payment refund required',
        classes: 'border-punch-rose bg-rose-50 text-punch-rose',
      };
    case 'AMOUNT_MISMATCH':
      return {
        label: 'Amount mismatch',
        classes: 'border-punch-rose bg-rose-50 text-punch-rose',
      };
  }
}
