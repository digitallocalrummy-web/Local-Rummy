import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

/**
 * Phone notifications (invitations, admin messages, chips added). They only work in a real
 * build (the APK): Expo Go and the web have no push, and Expo Go is missing some of the native
 * modules expo-notifications needs, so the module is loaded only when it can work.
 */
const canPush = Platform.OS !== 'web' && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;

type Notifs = typeof import('expo-notifications');
let mod: Notifs | null | undefined;
function notifications(): Notifs | null {
  if (mod !== undefined) return mod;
  mod = null;
  if (!canPush) return mod;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded only where it can work
    mod = require('expo-notifications') as Notifs;
    // while the app is open: invitations already pop up inside the app, so only show the others
    mod.setNotificationHandler({
      handleNotification: async (n) => {
        const invite = (n.request.content.data as { kind?: string } | undefined)?.kind === 'invite';
        return { shouldShowBanner: !invite, shouldShowList: true, shouldPlaySound: !invite, shouldSetBadge: false };
      },
    });
  } catch (e) {
    console.log('notifications not available:', (e as Error).message);
    mod = null;
  }
  return mod;
}

/**
 * Asks for permission and returns this phone's Expo push token, or null when push isn't
 * available (web, Expo Go, emulator, permission refused, or the build has no Firebase setup).
 */
export async function registerForPush(): Promise<string | null> {
  const N = notifications();
  if (!N) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- same reason as above
    const Device = require('expo-device') as typeof import('expo-device');
    if (!Device.isDevice) return null;
    if (Platform.OS === 'android') {
      await N.setNotificationChannelAsync('default', {
        name: 'Game alerts', importance: N.AndroidImportance.HIGH, vibrationPattern: [0, 250, 150, 250], lightColor: '#E8C66A',
      });
    }
    let { status } = await N.getPermissionsAsync();
    if (status !== 'granted') status = (await N.requestPermissionsAsync()).status;
    if (status !== 'granted') return null;
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId;
    if (!projectId) return null;
    return (await N.getExpoPushTokenAsync({ projectId })).data;
  } catch (e) {
    console.log('push not available:', (e as Error).message);
    return null;
  }
}
