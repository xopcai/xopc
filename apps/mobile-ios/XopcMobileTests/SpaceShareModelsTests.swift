import Foundation
import Testing
@testable import XopcMobile

struct SpaceShareModelsTests {
    @Test func normalizesStandardAndBareXopcSpaceLinks() throws {
        #expect(
            try SpaceShareURLNormalizer.normalizeBlueprintURL("https://tokyo-trip.xopc.space")
                == "https://tokyo-trip.xopc.space/__space_api__/blueprint"
        )
        #expect(
            try SpaceShareURLNormalizer.normalizeBlueprintURL("https://tokyo-trip.xopc.space/some/subpath?foo=bar")
                == "https://tokyo-trip.xopc.space/__space_api__/blueprint"
        )
        #expect(
            try SpaceShareURLNormalizer.normalizeBlueprintURL("tokyo-trip.xopc.space")
                == "https://tokyo-trip.xopc.space/__space_api__/blueprint"
        )
        #expect(
            try SpaceShareURLNormalizer.normalizeBlueprintURL("https://TOKYO-TRIP.XOPC.SPACE/__space_api__/blueprint")
                == "https://tokyo-trip.xopc.space/__space_api__/blueprint"
        )
    }

    @Test func unwrapsOnlyRemixImportWrapperLinks() throws {
        let hashLink = "https://app.xopc.ai/#/spaces/import?url=https%3A%2F%2Fbudget.xopc.space%2F__space_api__%2Fblueprint&title=Budget"
        #expect(
            try SpaceShareURLNormalizer.normalizeBlueprintURL(hashLink)
                == "https://budget.xopc.space/__space_api__/blueprint"
        )

        let pathLink = "https://app.xopc.ai/spaces/import?url=https%3A%2F%2Fplanner.xopc.space"
        #expect(
            try SpaceShareURLNormalizer.normalizeBlueprintURL(pathLink)
                == "https://planner.xopc.space/__space_api__/blueprint"
        )

        let deepLink = "xopc://spaces/import?url=https%3A%2F%2Fhabits.xopc.space"
        #expect(
            try SpaceShareURLNormalizer.normalizeBlueprintURL(deepLink)
                == "https://habits.xopc.space/__space_api__/blueprint"
        )

        // Regular *.xopc.space URL with an unrelated ?url= query must NOT unwrap to the query host.
        #expect(
            try SpaceShareURLNormalizer.normalizeBlueprintURL("https://tokyo.xopc.space/?url=https%3A%2F%2Fevil.example")
                == "https://tokyo.xopc.space/__space_api__/blueprint"
        )
    }

    @Test func rejectsInvalidUntrustedAndUserinfoHosts() {
        #expect(throws: SpaceShareURLNormalizationError.empty) {
            try SpaceShareURLNormalizer.normalizeBlueprintURL("   ")
        }
        #expect(throws: SpaceShareURLNormalizationError.invalidURL) {
            try SpaceShareURLNormalizer.normalizeBlueprintURL("http://tokyo-trip.xopc.space")
        }
        #expect(throws: SpaceShareURLNormalizationError.invalidURL) {
            try SpaceShareURLNormalizer.normalizeBlueprintURL("https://evil.com@tokyo-trip.xopc.space")
        }
        #expect(throws: SpaceShareURLNormalizationError.invalidURL) {
            try SpaceShareURLNormalizer.normalizeBlueprintURL("https://user:pass@tokyo-trip.xopc.space")
        }
        #expect(throws: SpaceShareURLNormalizationError.unsupportedHost("xopc.space")) {
            try SpaceShareURLNormalizer.normalizeBlueprintURL("https://evil.example.com/__space_api__/blueprint")
        }
        #expect(throws: SpaceShareURLNormalizationError.unsupportedHost("xopc.space")) {
            try SpaceShareURLNormalizer.normalizeBlueprintURL("https://fake-xopc.space")
        }
    }

    @Test func validatesCollaboratorEmails() {
        #expect(SpaceShareURLNormalizer.isValidCollaboratorEmail("alice+work@example.com"))
        #expect(SpaceShareURLNormalizer.isValidCollaboratorEmail("bob@sub.company.co"))
        #expect(!SpaceShareURLNormalizer.isValidCollaboratorEmail(""))
        #expect(!SpaceShareURLNormalizer.isValidCollaboratorEmail("not-an-email"))
        #expect(!SpaceShareURLNormalizer.isValidCollaboratorEmail("alice@localhost"))
        #expect(!SpaceShareURLNormalizer.isValidCollaboratorEmail("alice @example.com"))
    }

    @Test func decodesFullAndMinimalSpaceShareStatusPayloads() throws {
        let json = """
        {
          "active": true,
          "hostedShareConnected": true,
          "binding": {
            "id": "sh_1",
            "shareUrl": "https://tokyo.xopc.space",
            "expiresAt": "2027-01-26T00:00:00Z",
            "maxViews": null,
            "viewCount": 12,
            "snapshotRevision": 3,
            "title": "Tokyo Trip",
            "description": "Trip planner",
            "revoked": false,
            "spaceMeta": {
              "subdomainSlug": "tokyo",
              "spaceMode": "collaborative",
              "accessPolicy": "invite_only",
              "allowGuestSandboxPlay": true,
              "allowRemix": true,
              "allowedCollections": ["stops", "budget"],
              "lastCollabCursorMs": 1700000000000,
              "lastSyncedAtMs": 1700000005000
            }
          },
          "collections": [
            { "name": "stops", "title": "行程点" }
          ],
          "collaborators": [
            { "email": "alice@example.com", "role": "editor", "createdAt": "2026-12-27T01:00:00Z" }
          ]
        }
        """
        let decoded = try JSONDecoder().decode(SpaceShareStatus.self, from: Data(json.utf8))
        #expect(decoded.active == true)
        #expect(decoded.binding?.shareUrl == "https://tokyo.xopc.space")
        #expect(decoded.binding?.spaceMeta?.spaceMode == .collaborative)
        #expect(decoded.binding?.spaceMeta?.accessPolicy == .inviteOnly)
        #expect(decoded.collections.first?.displayTitle == "行程点")
        #expect(decoded.collaborators.first?.email == "alice@example.com")
        #expect(decoded.collaborators.first?.role == .editor)

        let minimal = try JSONDecoder().decode(SpaceShareStatus.self, from: Data("{\"active\":false}".utf8))
        #expect(minimal.active == false)
        #expect(minimal.collections.isEmpty)
        #expect(minimal.collaborators.isEmpty)
    }
}
