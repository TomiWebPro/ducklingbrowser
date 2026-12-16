import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { UserContext } from "../auth/user-context.interface.js";
import { SyncService } from "./sync.service.js";

function createService(): {
  service: SyncService;
  sendMock: jest.Mock;
} {
  const config = {
    get: (key: string) => {
      switch (key) {
        case "S3_ENDPOINT":
          return "http://127.0.0.1:9000";
        case "S3_ACCESS_KEY_ID":
          return "minioadmin";
        case "S3_SECRET_ACCESS_KEY":
          return "minioadmin";
        case "S3_BUCKET":
          return "duckling-test";
        default:
          return undefined;
      }
    },
  } as unknown as ConfigService;

  const service = new SyncService(config);
  const sendMock = jest.fn().mockResolvedValue({});
  (service as unknown as { s3Client: { send: jest.Mock } }).s3Client = {
    send: sendMock,
  };
  return { service, sendMock };
}

const cloudUser: UserContext = {
  mode: "cloud",
  prefix: "users/u1/",
  profileLimit: 0,
  sub: "u1",
};

const selfHostedUser: UserContext = {
  mode: "self-hosted",
  prefix: "",
  profileLimit: 0,
};

describe("SyncService validation & security guards", () => {
  it("rejects empty or whitespace prefix in deletePrefix for both cloud and self-hosted", async () => {
    const { service, sendMock } = createService();
    await expect(
      service.deletePrefix({ prefix: "" }, cloudUser),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.deletePrefix({ prefix: "   " }, cloudUser),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.deletePrefix({ prefix: "" }, selfHostedUser),
    ).rejects.toThrow(BadRequestException);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("rejects path traversal, leading slash, null bytes, and internal manifest overwrites", async () => {
    const { service } = createService();
    for (const badKey of [
      "",
      "/abs/key",
      "profiles/../other",
      "bad\0key",
      ".duckling-sync-manifest",
      "profiles/.duckling-sync-manifest",
    ]) {
      await expect(
        service.stat({ key: badKey }, selfHostedUser),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.presignUpload({ key: badKey }, selfHostedUser),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.presignDownload({ key: badKey }, selfHostedUser),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it("allows empty prefix in list() and strips internal manifest from results", async () => {
    const { service, sendMock } = createService();
    sendMock.mockResolvedValueOnce({
      Contents: [
        { Key: ".duckling-sync-manifest", Size: 10 },
        { Key: "profiles/p1/meta.json", Size: 42 },
      ],
      IsTruncated: false,
    });

    const result = await service.list({ prefix: "" }, selfHostedUser);
    expect(result.objects).toHaveLength(1);
    expect(result.objects[0]?.key).toBe("profiles/p1/meta.json");
  });

  it("delete() returns deleted:false on S3 NotFound but rethrows real S3 failures", async () => {
    const { service, sendMock } = createService();
    sendMock.mockRejectedValueOnce({ name: "NoSuchKey" });
    await expect(
      service.delete({ key: "profiles/missing.json" }, selfHostedUser),
    ).resolves.toEqual({ deleted: false, tombstoneCreated: false });

    sendMock.mockRejectedValueOnce(new Error("S3 internal error"));
    await expect(
      service.delete({ key: "profiles/broken.json" }, selfHostedUser),
    ).rejects.toThrow("S3 internal error");
  });

  it("presignUploadBatch and presignDownloadBatch enforce batch limits and validate entries", async () => {
    const { service } = createService();
    await expect(
      service.presignUploadBatch(
        {
          items: Array.from({ length: 1001 }, (_, i) => ({ key: `k/${i}` })),
        },
        selfHostedUser,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.presignDownloadBatch(
        { keys: ["ok/key", "bad/../key"] },
        selfHostedUser,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it("enforces cloud profile limits on presignUpload", async () => {
    const { service, sendMock } = createService();
    sendMock.mockResolvedValueOnce({
      CommonPrefixes: [{ Prefix: "users/u1/profiles/p1/" }],
    });
    await expect(
      service.presignUpload(
        { key: "profiles/p2/meta.json" },
        { ...cloudUser, profileLimit: 1 },
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
