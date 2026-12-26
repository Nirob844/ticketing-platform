import { GatewayClient } from '@/components/gateway/GatewayClient';

export default async function GatewayPage({
  params,
}: {
  params: Promise<{ paymentRef: string }>;
}) {
  const { paymentRef } = await params;
  return <GatewayClient paymentRef={decodeURIComponent(paymentRef)} />;
}
