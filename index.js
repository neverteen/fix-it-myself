import { registerRootComponent } from 'expo';
import { Platform, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AppV2 from './AppV3';
import LegacyApp from './App';

// Keep the existing Render demo usable until the Vercel database is connected.
const App = (process.env.EXPO_PUBLIC_API_URL || '').includes('onrender.com') ? LegacyApp : AppV2;

function Root() {
  return <View dataSet={Platform.OS === 'web' ? { webShell: 'true' } : undefined} style={Platform.OS === 'web' ? styles.webShell : styles.nativeRoot}>
    <SafeAreaProvider><App /></SafeAreaProvider>
  </View>;
}

const styles = StyleSheet.create({
  nativeRoot: { flex: 1 },
  webShell: { flex: 1, width: '100%', maxWidth: 480, alignSelf: 'center', backgroundColor: '#f7f8fa', overflow: 'hidden' },
});

registerRootComponent(Root);
