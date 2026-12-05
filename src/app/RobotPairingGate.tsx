import type { PropsWithChildren } from 'react';

// Native tablets already receive their device configuration during setup.
export function RobotPairingGate({ children }: PropsWithChildren) {
  return <>{children}</>;
}
