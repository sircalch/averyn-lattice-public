export interface PwaServiceWorkerEnvironment {
  production: boolean;
  serviceWorkerSupported: boolean;
  nativeDesktop: boolean;
}

export function shouldRegisterPwaServiceWorker({
  production,
  serviceWorkerSupported,
  nativeDesktop,
}: PwaServiceWorkerEnvironment): boolean {
  return production && serviceWorkerSupported && !nativeDesktop;
}
