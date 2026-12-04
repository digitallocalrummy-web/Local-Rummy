import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';

// while the app is open: invitations already pop up inside the app, so only show the others
Notifications.setNotificationHandler({
  handleNotification: async (n) => {
    const invite = (n.request.content.data as { kind?: string } | undefined)?.kind === 'invite';
    return { shouldShowBanner: !invite, shouldShowList: true, shouldPlaySound: !invite, shouldSetBadge: false };
  },
});

/**
 * Asks for permission and returns this phone's Expo push token, or null when push isn't
 * available (web, emulator, Expo Go, permission refused, or the build has no Firebase setup).
 */
export async function registerForPush(): Promise<string | null> {
  if (Platform.OS === 'web' || !Device.isDevice) return null;
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Game alerts', importance: AndroidImportance.HIGH, vibrationPattern: [0, 250, 150, 250], lightColor: '#E8C66A',
      });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') return null;
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId;
    if (!projectId) return null;
    return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  } catch (e) {
    console.log('push not available:', (e as Error).message);
    return null;
  }
}
