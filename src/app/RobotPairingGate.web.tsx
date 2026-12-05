import { useRef, useState, type PropsWithChildren } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { AppText, Button, Card, Notice, Screen } from '../components/ui';
import { apiClient } from '../services/api/client';
import { DEFAULT_ROBOT_CODE } from '../services/api/config';
import { robotMapService } from '../services/api/robotMapService';
import { colors } from '../theme';

export function RobotPairingGate({ children }: PropsWithChildren) {
  const [paired, setPaired] = useState(false);
  const [code, setCode] = useState(DEFAULT_ROBOT_CODE);
  const [secret, setSecret] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  async function pair() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await apiClient.pairDevice(code.trim(), secret);
      const robotId = apiClient.getRobotId();
      if (!robotId) throw new Error('Thiết bị chưa nhận được mã định danh từ máy chủ.');
      await robotMapService.signInViewer(username.trim(), password, robotId);
      setSecret('');
      setPassword('');
      setPaired(true);
    } catch (cause) {
      setError(cause instanceof TypeError ? 'Không kết nối được máy chủ. Kiểm tra kết nối mạng.' :
        cause instanceof Error ? cause.message : 'Chưa ghép được thiết bị.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (paired) return <>{children}</>;
  return (
    <Screen contentStyle={styles.screen}>
      <Card style={styles.card}>
        <AppText variant="title">Ghép màn hình với robot</AppText>
        <AppText>Nhập thông tin thiết bị và tài khoản có quyền xem robot. Bạn cần ghép lại khi tải lại trang.</AppText>
        {[
          { label: 'Mã robot', value: code, change: setCode, hidden: false },
          { label: 'Khóa thiết bị', value: secret, change: setSecret, hidden: true },
          { label: 'Tên tài khoản vận hành', value: username, change: setUsername, hidden: false },
          { label: 'Mật khẩu tài khoản', value: password, change: setPassword, hidden: true },
        ].map(field => (
          <View key={field.label} style={styles.field}>
            <AppText variant="label">{field.label}</AppText>
            <TextInput accessibilityLabel={field.label} autoCapitalize="none" autoCorrect={false}
              editable={!busy} value={field.value} onChangeText={field.change}
              secureTextEntry={field.hidden} style={styles.input} />
          </View>
        ))}
        {!!error && <Notice message={error} tone="error" />}
        <Button title="Kết nối robot" onPress={pair} loading={busy}
          disabled={busy || !code.trim() || !secret || !username.trim() || !password} />
      </Card>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 20 },
  card: { width: '100%', maxWidth: 520, gap: 12, padding: 20 },
  field: { gap: 4 },
  input: { minHeight: 44, borderRadius: 8, borderWidth: 1, borderColor: colors.borderMuted,
    backgroundColor: colors.surfaceMuted, color: colors.textPrimary, paddingHorizontal: 12, fontSize: 16 },
});
