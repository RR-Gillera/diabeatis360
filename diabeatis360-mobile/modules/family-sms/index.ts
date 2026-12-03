import { requireOptionalNativeModule } from 'expo-modules-core';

// The JavaScript side of modules/family-sms (Android only, DECISIONS.md D45). In Expo Go, on iPhone and on the web the
// native part does not exist, so this is null and the app says texting works only in the installed Android app.
export type SmsResult = 'sent' | 'failed' | 'no-permission' | 'no-telephony' | 'timeout';

type FamilySmsNative = {
  send(phone: string, message: string): Promise<SmsResult>;
};

export const FamilySms = requireOptionalNativeModule<FamilySmsNative>('FamilySms');
