import { createContext, useContext, useRef, useState, type PropsWithChildren } from 'react';
import { Modal, Platform, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { AppText, Button, Card, Notice } from '../../components/ui';
import { apiClient } from '../../services/api/client';
import { DEFAULT_ROBOT_CODE } from '../../services/api/config';
import { robotMapService } from '../../services/api/robotMapService';
import { colors, radii, spacing } from '../../theme';

const RobotConnectionContext = createContext<(() => void) | undefined>(undefined);

export function useRobotConnectionPrompt() {
  return useContext(RobotConnectionContext);
}

export function RobotConnectionProvider({ children }: PropsWithChildren) {
  const [connected, setConnected] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const requestConnection = Platform.OS === 'web' && !connected ? () => setDialogOpen(true) : undefined;

  return (
    <RobotConnectionContext.Provider value={requestConnection}>
      {children}
      {requestConnection && dialogOpen && (
        <RobotConnectionDialog
          onClose={() => setDialogOpen(false)}
          onConnected={() => {
            setConnected(true);
            setDialogOpen(false);
          }}
        />
      )}
    </RobotConnectionContext.Provider>
  );
}

function RobotConnectionDialog({ onClose, onConnected }: { onClose: () => void; onConnected: () => void }) {
  const [code, setCode] = useState(DEFAULT_ROBOT_CODE);
  const [secret, setSecret] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const canSubmit = Boolean(code.trim() && secret && username.trim() && password);

  async function connect() {
    if (submitting.current || !canSubmit) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await apiClient.pairDevice(code.trim(), secret);
      const robotId = apiClient.getRobotId();
      if (!robotId) throw new Error('Máy chủ chưa cấp mã định danh cho robot.');
      await robotMapService.signInViewer(username.trim(), password, robotId);
      onConnected();
    } catch (cause) {
      setError(cause instanceof TypeError
        ? 'Không kết nối được máy chủ. Kiểm tra kết nối mạng.'
        : cause instanceof Error ? cause.message : 'Chưa kết nối được robot.');
    } finally {
      setBusy(false);
      submitting.current = false;
    }
  }

  function dismiss() {
    if (!submitting.current) onClose();
  }

  return (
    <Modal transparent visible animationType="fade" onRequestClose={dismiss}>
      <ScrollView style={styles.scrim} contentContainerStyle={styles.dialog} keyboardShouldPersistTaps="handled">
        <Card style={styles.card}>
          <AppText variant="heading" accessibilityRole="header">Kết nối robot</AppText>
          <AppText variant="caption">Dùng khóa thiết bị và tài khoản vận hành để mở dữ liệu trực tiếp.</AppText>
          {[
            { label: 'Mã robot', value: code, change: setCode, hidden: false },
            { label: 'Khóa thiết bị', value: secret, change: setSecret, hidden: true },
            { label: 'Tên tài khoản vận hành', value: username, change: setUsername, hidden: false },
            { label: 'Mật khẩu tài khoản', value: password, change: setPassword, hidden: true },
          ].map(field => (
            <View key={field.label} style={styles.field}>
              <AppText variant="label">{field.label}</AppText>
              <TextInput
                accessibilityLabel={field.label}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
                onChangeText={field.change}
                secureTextEntry={field.hidden}
                style={styles.input}
                value={field.value}
              />
            </View>
          ))}
          {!!error && <Notice message={error} tone="error" />}
          <View style={styles.actions}>
            <Button title="Đóng" variant="secondary" onPress={dismiss} disabled={busy} />
            <Button title="Kết nối" onPress={() => void connect()} loading={busy} disabled={!canSubmit} />
          </View>
        </Card>
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(7, 22, 33, 0.64)' },
  dialog: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  card: { width: '100%', maxWidth: 460, gap: spacing.sm, padding: spacing.lg },
  field: { gap: spacing.xs },
  input: {
    minHeight: 44,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderMuted,
    backgroundColor: colors.surfaceMuted,
    color: colors.textPrimary,
    paddingHorizontal: spacing.sm,
    fontSize: 16,
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: spacing.sm },
});
