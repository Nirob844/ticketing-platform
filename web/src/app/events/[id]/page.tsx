import { SeatMapClient } from '@/components/seat-map/SeatMapClient';

export default async function EventSeatMapPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <SeatMapClient eventId={id} />;
}
