/** Hex digits of the content hash in a pack file name (`aws/compute.3fa9c01b22.json`). */
export const PACK_FILE_HASH_LENGTH = 10;

/** Pack files named after their content (chunks and the search rows) never change, so servers may cache them forever. */
export const HASHED_PACK_FILE = new RegExp(`\\.[0-9a-f]{${PACK_FILE_HASH_LENGTH}}\\.json$`);
