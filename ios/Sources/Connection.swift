import SwiftUI

/// The app's one connection: the first saved address, opened straight away; asked for on first run, gunk.work a tap away.
/// Other saved addresses live in the Addresses sheet (the icon's Change Address action, or a failed load's screen).
struct Connection: View {
    @ObservedObject var shell: Shell
    @AppStorage("servers") private var saved = ""

    private var addresses: [URL] { saved.components(separatedBy: "\n").compactMap(origin) }

    var body: some View {
        Group {
            if let current = addresses.first {
                // A new address is a new page: its own web view and failure state.
                Instance(origin: current, shell: shell).id(current)
            } else {
                FirstRun(connect: use)
            }
        }
        .sheet(isPresented: $shell.showsAddresses) {
            Addresses(addresses: addresses, use: { use($0); shell.showsAddresses = false }, save: save)
        }
    }

    // The address in use goes first, so it's the one opened next launch.
    private func use(_ url: URL) { save([url] + addresses.filter { $0 != url }) }

    private func save(_ urls: [URL]) {
        saved = urls.map(\.absoluteString).joined(separator: "\n")
    }
}

/// The hosted Gunk, offered on first run. Any other server is typed in.
private let hostedAddress = "gunk.work"

// Store only HTTPS origins, never a link, token or credentials. A pasted dashboard address (`…/_/`) is taken as its origin.
func origin(_ input: String) -> URL? {
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    let full = text.contains("://") ? text : "https://" + text
    guard var parts = URLComponents(string: full, encodingInvalidCharacters: false),
          parts.scheme?.lowercased() == "https", let host = parts.host, !host.isEmpty,
          parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
          ["", "/", "/_", "/_/"].contains(parts.path), (1...65535).contains(parts.port ?? 443)
    else { return nil }
    parts.scheme = "https"
    parts.host = host.lowercased()
    if parts.port == 443 { parts.port = nil }
    parts.path = "/"
    return parts.url
}

extension URL {
    /// A saved origin as it's typed: its host, and its port if not 443 (`formatted()` drops the port).
    var address: String { (host ?? "") + (port.map { ":\($0)" } ?? "") }
}

private struct AddressField: View {
    let connect: (URL) -> Void
    @State private var address = ""

    var body: some View {
        Section {
            TextField("gunk.example.com", text: $address)
                .keyboardType(.URL)
                .textContentType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit(submit)
            Button("Connect", action: submit)
                .disabled(origin(address) == nil)
        } header: {
            Text("Server")
        } footer: {
            if !address.isEmpty && origin(address) == nil {
                Text("Enter an HTTPS address without a path.")
            }
        }
    }

    private func submit() {
        guard let url = origin(address) else { return }
        address = ""
        connect(url)
    }
}

private struct FirstRun: View {
    let connect: (URL) -> Void

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button("Use \(hostedAddress)") {
                        if let url = origin(hostedAddress) { connect(url) }
                    }
                } footer: {
                    Text("Or connect to your own server.")
                }
                AddressField(connect: connect)
            }
            .navigationTitle("Gunk")
        }
    }
}

private struct Addresses: View {
    let addresses: [URL]
    let use: (URL) -> Void
    let save: ([URL]) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                if !addresses.isEmpty {
                    Section {
                        ForEach(addresses, id: \.self) { url in
                            Button { use(url) } label: {
                                HStack {
                                    Text(url.address).foregroundStyle(Color.primary)
                                    Spacer()
                                    if url == addresses.first {
                                        Image(systemName: "checkmark").foregroundStyle(Color.accentColor)
                                    }
                                }
                            }
                        }
                        .onDelete { offsets in
                            var remaining = addresses
                            remaining.remove(atOffsets: offsets)
                            save(remaining)
                        }
                    } footer: {
                        Text("Removing an address doesn’t sign you out of it.")
                    }
                }
                AddressField(connect: use)
            }
            .navigationTitle("Addresses")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}
