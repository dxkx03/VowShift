import Foundation
import FoundationModels

struct Candidate: Codable {
    let index: Int
    let price: String
    let bond: String
    let expectedDeliveryBps: Int
    let netCost: String
    let scenarioPayout: String
}

struct Selection: Encodable {
    let index: Int
    let reason: String
}

guard case .available = SystemLanguageModel.default.availability else {
    FileHandle.standardError.write(Data("Apple Foundation Models unavailable\n".utf8))
    exit(1)
}

do {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    let candidates = try JSONDecoder().decode([Candidate].self, from: data)
    guard (1...64).contains(candidates.count),
          candidates.map(\.index) == Array(1...candidates.count) else { exit(2) }
    let schema = try GenerationSchema(root: DynamicGenerationSchema(
        name: "ReservationChoice",
        description: "An eligible reservation selected by its index and a concise economic reason.",
        properties: [
            .init(name: "index", description: "Choose one listed candidate index.",
                  schema: .init(name: "CandidateIndex", anyOf: candidates.map { String($0.index) })),
            .init(name: "reason", description: "One short qualitative sentence, without numerical figures, explaining the comparison.",
                  schema: .init(type: String.self))
        ]
    ), dependencies: [])
    let session = LanguageModelSession(instructions: """
    You purchase reserved computing capacity. All candidates already meet the hardware, timing and budget constraints.
    Compare net cost per expected delivered unit and bond protection. Use the supplied numbers.
    All currency amounts are integer token base units. Expected delivery is a scenario assumption in basis points.
    Select one offered index. Give a brief qualitative reason comparing their relative cost, expected delivery or bond protection. Omit numbers, indices, equations and computed figures from the reason. Exact values are shown separately.
    """)
    let input = String(decoding: try JSONEncoder().encode(candidates), as: UTF8.self)
    let response = try await session.respond(to: input, schema: schema,
        options: GenerationOptions(sampling: .greedy, maximumResponseTokens: 160))
    let generatedIndex = try response.content.value(String.self, forProperty: "index")
    let reason = try response.content.value(String.self, forProperty: "reason")
    guard let index = Int(generatedIndex), candidates.indices.contains(index - 1),
          !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, reason.count <= 400 else { exit(3) }
    FileHandle.standardOutput.write(try JSONEncoder().encode(Selection(index: index, reason: reason)))
} catch {
    FileHandle.standardError.write(Data("Apple Foundation Models generation failed: \(error.localizedDescription)\n".utf8))
    exit(1)
}
