import { registerPlugin } from "@capacitor/core";
export type DirectItem = {
  subject: string;
  from: string;
  messageId?: string;
  uid?: number;
  date?: number;
  preview?: string;
  unavailable?: boolean;
};
export const device = registerPlugin<{
  energy: () => Promise<{ nwh?: number }>;
  connect: (options: any) => Promise<{
    outcome: string;
    items?: DirectItem[];
  }>;
}>("DeviceMailbox");
