import Foundation

/// JSON encode/decode helpers shared by the app and host.
///
/// The app<->host transport is newline-delimited JSON (one compact object per
/// line, no pretty-printing). These helpers keep that contract in one place.
public enum LilCodec {

    /// The largest message the relay path carries: Chrome's own cap on a
    /// message an extension sends to its native host (64 MiB, per Chrome's
    /// native messaging docs). A full history-window reply (issue #41) is
    /// several MB; nothing larger can reach the host, so neither hop cuts lower.
    public static let maxMessageBytes = 64 * 1024 * 1024

    /// macOS 27 keeps large freed malloc blocks charged to the process.
    /// Anonymous mappings commit only the pages we read into, and Data
    /// unmaps them on release, including on a short read.
    public static func receiveBuffer(count: Int) -> Data {
        if count >= 256 * 1024,
           let mapping = mmap(nil, count, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0),
           mapping != MAP_FAILED {
            return Data(bytesNoCopy: mapping, count: count, deallocator: .unmap)
        }
        return Data(count: count)
    }

    /// A single encoder configured to emit compact JSON with no stray newlines.
    /// (JSONEncoder never inserts newlines unless `.prettyPrinted` is set, so
    /// the encoded bytes are safe to frame with a trailing '\n'.)
    public static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        // Deterministic key order helps logging/debugging; harmless on the wire.
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(value)
    }

    public static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        try JSONDecoder().decode(type, from: data)
    }

    /// Read the routing keys from the leading plain string members of a JSON
    /// object. The rest of the payload goes untouched to the recipient.
    public static func peekEnvelope(from data: Data) -> LilMessage? {
        data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            var index = 0

            func skipWhitespace() {
                while index < bytes.count {
                    switch bytes[index] {
                    case 0x20, 0x09, 0x0A, 0x0D: index += 1
                    default: return
                    }
                }
            }

            func consume(_ byte: UInt8) -> Bool {
                skipWhitespace()
                guard index < bytes.count, bytes[index] == byte else { return false }
                index += 1
                return true
            }

            func plainString() -> String? {
                guard consume(0x22) else { return nil } // "
                let start = index
                while index < bytes.count {
                    switch bytes[index] {
                    case 0x22:
                        defer { index += 1 }
                        return String(bytes: bytes[start..<index], encoding: .utf8)
                    case 0...0x1F, 0x5C: return nil // Control byte or escape.
                    default: index += 1
                    }
                }
                return nil
            }

            guard consume(0x7B) else { return nil } // {
            var type: String?
            var id: String?
            repeat {
                guard let key = plainString(), consume(0x3A), // :
                      let value = plainString() else { return nil }
                switch key {
                case "type" where type == nil: type = value
                case "id" where id == nil: id = value
                case "type", "id": return nil
                default: break
                }

                skipWhitespace()
                guard index < bytes.count else { return nil }
                if let type, let id, bytes[index] == 0x2C || bytes[index] == 0x7D {
                    return LilMessage(type: type, id: id)
                }
            } while consume(0x2C) // ,
            return nil
        }
    }

    /// Encode `value` as a single newline-terminated JSON line (UTF-8).
    public static func encodeLine<T: Encodable>(_ value: T) throws -> Data {
        var data = try encode(value)
        data.append(0x0A) // '\n'
        return data
    }

    /// Decode one JSON line (a trailing newline, if present, is tolerated).
    public static func decodeLine<T: Decodable>(_ type: T.Type, from line: Data) throws -> T {
        var slice = line
        if slice.last == 0x0A { slice.removeLast() }
        return try decode(type, from: slice)
    }
}

/// Accumulates bytes from a stream and yields complete newline-delimited lines.
/// Robust to partial reads: a line split across two reads is buffered until the
/// terminating '\n' arrives.
public final class LineBuffer {
    private var buffer = Data()

    public init() {}

    /// Append newly read bytes and return every complete line contained so far.
    /// The trailing partial line (no newline yet) stays buffered.
    /// Only the incoming bytes are scanned: the buffered partial line already
    /// holds no newline, so a multi-MB line reassembles in linear time.
    public func append(_ data: Data) -> [Data] {
        var searchFrom = buffer.endIndex
        buffer.append(data)
        var lines: [Data] = []
        while let nl = buffer[searchFrom...].firstIndex(of: 0x0A) {
            let line = buffer.subdata(in: buffer.startIndex..<nl)
            lines.append(line)
            // Advance past the newline; what remains is unscanned.
            buffer.removeSubrange(buffer.startIndex...nl)
            searchFrom = buffer.startIndex
        }
        return lines
    }

    /// Any bytes buffered after the last newline (used at EOF if a caller wants
    /// to attempt a final unterminated line — normally ignored).
    public var pending: Data { buffer }
}
