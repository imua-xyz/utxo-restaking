import assert from "assert";
import * as cs from "@cubist-labs/cubesigner-sdk";
import * as csFs from "@cubist-labs/cubesigner-sdk-fs-storage";

/**
 * Represents a User with a unique ID and associated organization IDs.
 * @typedef {Object} User
 * @property {string} user_id - The global unique ID of the user.
 * @property {string[]} org_ids - The IDs of organizations the user belongs to.
 */
interface User {
  user_id: string;
  org_ids: string[];
}

/**
 * Represents an Organization with an enabled status.
 * @typedef {Object} Org
 * @property {function(): Promise<boolean>} enabled - A function that returns a promise resolving to a boolean indicating if the organization is enabled.
 */
interface Org {
  enabled: () => Promise<boolean>;
}

/**
 * Creates a CubeSignerClient using a session file path.
 * @param {string} sessionFilePath - The file path to the session file.
 * @returns {Promise<cs.CubeSignerClient|null>} A promise that resolves to a CubeSignerClient if successful, or null if an error occurs.
 */
export async function createCubeSignerClient(sessionFilePath: string): Promise<cs.CubeSignerClient | null> {
  try {
    const client = await cs.CubeSignerClient.create(new csFs.JsonFileSessionManager(sessionFilePath));
    console.log("CubeSignerClient created successfully");
    return client;
  } catch (error) {
    console.error("Unable to find file", error);
    return null;
  }
}

/**
 * Creates a CubeSignerClient using a default session manager or a provided token.
 * @param {string|null} [CUBE_SIGNER_TOKEN] - An optional token for session management. If not provided, the default session manager is used.
 * @returns {Promise<cs.CubeSignerClient|null>} A promise that resolves to a CubeSignerClient if successful, or null if an error occurs.
 */
export async function createCubeSignerClientWithDefault(
  CUBE_SIGNER_TOKEN?: string | null,
): Promise<cs.CubeSignerClient | null> {
  try {
    const session = CUBE_SIGNER_TOKEN
      ? new csFs.JsonFileSessionManager(CUBE_SIGNER_TOKEN)
      : csFs.defaultSignerSessionManager();
    const client = await cs.CubeSignerClient.create(session);
    console.log("CubeSignerClient created successfully");
    return client;
  } catch (error) {
    console.error("Unable to create CubeSignerClient", error);
    return null;
  }
}

/**
 * Fetches and logs user and organization information, asserting certain conditions.
 * @param {cs.CubeSignerClient} cubesigner - The CubeSignerClient instance used to fetch user and organization information.
 * @returns {Promise<void>} A promise that resolves when the operation is complete.
 */
export async function getUserAndOrgInfo(cubesigner: cs.CubeSignerClient): Promise<void> {
  try {
    const me: User = await cubesigner.user();
    console.log(me);

    assert(me.user_id, "User ID is missing"); // Ensure each user has a globally unique ID
    assert(me.org_ids, "Organization IDs are missing"); // Ensure all organization IDs the user belongs to exist
    assert(me.org_ids.length === 1, "User is not a member of exactly one organization"); // Assume the user belongs to exactly one organization

    const org: Org = await cubesigner.org();
    assert(await org.enabled(), "Organization is not enabled"); // Assume the organization is enabled
  } catch (error) {
    console.error("Error fetching user or organization info:", error);
  }
}
