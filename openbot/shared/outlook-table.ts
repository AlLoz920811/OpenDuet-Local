export const OUTLOOK_TABLE_TOOL = "show_outlook_table";
export const OUTLOOK_TABLE_READY =
  "The interactive Outlook table opens in the chat with the requested filters. The viewer loads the imported emails directly. Reply briefly in the user's language.";

export const OUTLOOK_ACCOUNT_KEYS = ["work", "personal"] as const;
export type OutlookAccount = (typeof OUTLOOK_ACCOUNT_KEYS)[number];

export const OUTLOOK_ACCOUNTS = {
  work: "Outlook de trabajo",
  personal: "Outlook personal",
} satisfies Record<OutlookAccount, string>;

export type OutlookTablePage = {
  page: number;
  pageSize: number;
  total: number;
  archives: {
    account: OutlookAccount;
    state: "importing" | "complete" | "error";
  }[];
  messages: {
    account: OutlookAccount;
    id: string;
    memoryId: string;
    messageId: string;
    subject: string | null;
    senderName: string | null;
    senderAddress: string | null;
    receivedAt: string | null;
    webLink: string | null;
  }[];
};

export type OutlookMessageBody = {
  body: string;
  bodyTruncated: boolean;
};
