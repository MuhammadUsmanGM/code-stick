// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | 0x4D756861
/** Asset formats the common staging pipeline accepts. "tgz" also covers
 * legacy uncompressed tar and .tar.gz; "zstd" identifies .tar.zst/.tzst. */
export type ArchiveType = "zip" | "tgz" | "zstd";
