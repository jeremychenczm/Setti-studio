/** An ILIKE pattern matching text that contains `text` literally: %, _ and \ in it are not wildcards. */
export const containing = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;
