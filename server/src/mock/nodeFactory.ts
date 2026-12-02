/**
 * The FileNode builder the demo seeds share.
 *
 * Both seeds — the company knowledge base and the outbound lists — shape the
 * mock's nodes the same way: a directory, or a JSON file whose blob belongs to
 * the account that holds it. One definition lives here so a seeded node has a
 * mock FileNode's shape wherever it is built.
 */
import { APP_DOCUMENT_TYPE } from "../shared/appFolder.js";
import type { Obj } from "./types.js";

/** How a seed hands bytes to the mock's blob store. */
export type PutBlob = (accountId: string, data: string | Buffer, type: string) => string;

export function nodeFactory(putBlob: PutBlob, at: string) {
  // A fresh rights object per node: mutating one node's rights can never touch
  // another's.
  const rights = () => ({
    mayRead: true,
    mayAddChildren: true,
    mayRename: true,
    mayDelete: true,
    mayModifyContent: true,
    mayShare: true,
  });
  return {
    dir(id: string, parentId: string | null, name: string): Obj {
      return {
        id,
        parentId,
        nodeType: "directory",
        blobId: null,
        size: null,
        name,
        type: null,
        created: at,
        modified: at,
        myRights: rights(),
        shareWith: {},
      };
    },
    json(
      id: string,
      parentId: string,
      name: string,
      doc: unknown,
      accountId: string,
    ): Obj {
      const data = JSON.stringify(doc);
      return {
        id,
        parentId,
        nodeType: "file",
        blobId: putBlob(accountId, data, APP_DOCUMENT_TYPE),
        size: Buffer.byteLength(data),
        name,
        type: APP_DOCUMENT_TYPE,
        created: at,
        modified: at,
        myRights: rights(),
        shareWith: {},
      };
    },
  };
}
