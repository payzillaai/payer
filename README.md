# Payzilla payer

Let your AI assistant pay for things on the Payzilla Marketplace, in USDC on Solana, from a small wallet of its own. The wallet's key stays in your computer's keychain; Payzilla never sees it.

MIT licence · release v0.4.1 (signed tag) · Node.js 24+ · macOS, Linux, Windows · for developers who run an AI assistant with local MCP servers (tested with Claude Code)

**Cost to try:** the tool is free. You put a little USDC in the small wallet and pay only the listing's price (from 0.01 USDC). Payzilla pays the network fee today.

```bash
git clone --branch v0.4.1 https://github.com/payzillaai/payer.git ~/payzilla-payer; node ~/payzilla-payer/src/setup.ts
```
Setup installs what the tool needs, makes the small wallet (only if this computer has none), adds `payzilla-wallet` and the Marketplace to Claude Code, and prints the line for Codex. Then it prints the wallet's address and a link a Solana wallet can open to send it USDC. Running it again keeps the wallet and the entries it finds. Setup runs on macOS and Linux (tested by us on macOS; on Linux its tests pass in CI, but a real setup has not been run yet); on Windows, use the steps by hand below.

Then ask your assistant: "Find a Payzilla listing for X and pay it with payzilla-wallet." The cap per payment is 0.50 USDC until you change it: `node ~/payzilla-payer/src/server.ts cap 1`.

Ask before you pay, or look back: "Check this listing before you pay it" or "What did my wallet pay?" The `check` tool only reads: it pays nothing and signs nothing.

- Git may print that the release tag "is not a commit". The release tag is a signed tag pointing at a commit; the warning is harmless.
- If you already have an MCP server named `payzilla-wallet`, setup keeps it and tells you. To try it in a clean Claude Code session with only the servers from one file: `claude --strict-mcp-config --mcp-config <file.json>`.
- Your assistant may ask you to approve `pay_listing` before the first payment (Claude Code did in auto mode in our test); that is expected because the tool sends real money.
- For development (typecheck and tests), install with `npm ci --ignore-scripts` instead. It adds the test tools.

## Status: Early. Real money. Use with caution.
This tool lets an AI assistant pay Payzilla Marketplace listings in USDC on Solana mainnet from a small wallet whose key is kept in your operating system's keychain. **It uses real money.**

**What can go wrong.** An AI assistant using this tool can pay without asking you each time. It can be misled by listing text or by other content (prompt injection), can make mistakes, and can be affected by bugs in this tool, in Payzilla's service or in a seller's service. Any program that runs as your user on your computer, including the AI assistant's shell, may be able to read the key in your keychain. A Solana transaction cannot be undone.

**What protects you** is only: the small balance of the wallet this tool creates, the per-payment cap you set (0.50 USDC by default, up to 10 USDC), a repeat guard (10 payments an hour), your allowed list if you make one, and Payzilla's service limits (50 USDC per payment and 5,000 USDC a day across all users). These are safety nets, not guarantees, and they can change. Put in only what you are ready to lose. Withdraw what you do not need.

**Verified** means Payzilla marked a listing itself after looking at it. It is not an endorsement or a guarantee. Payzilla may refuse a payment, change limits or stop the service at any time. Payzilla pays the network fee today and may stop doing so.

**No warranty.** The code is under the MIT licence: provided "as is", without warranty of any kind, and the authors are not liable for any loss. The licence covers the code only. It gives you no right to the Payzilla name, logo or other trademarks. This is not financial, legal or tax advice. You are responsible for using it lawfully where you live.

**Install safely.** Pin a release tag or a commit hash; do not pull blindly. Install with `npm ci --ignore-scripts`. Report security problems to hello@payzilla.ai before posting them publicly.

## What it does
- Reads the listing from the Payzilla Marketplace and takes the receiving wallet and the price from it.
- Pays only if the payment terms name that same wallet and price, the price is within your cap, and fewer than 10 payments went through in the last hour. Otherwise it pays nothing and gives you the listing's pay link, so you can pay yourself.
- Pays Verified listings only, unless you turn on paid addresses: `node src/server.ts paid-addresses on`. Then it also pays Unverified sellers at `https://paywith.payzilla.ai/x/<service id>`. Payzilla has not checked them. Your cap, the 10 payments an hour and your allowed list still apply. Turn it off with `paid-addresses off`. An assistant that has only this tool cannot turn it on; one that can run commands or write files on your computer can.
- Returns the seller's answer with the transaction, marked as seller data. For a listing that is not a paid address, the answer is cut at 1,000 characters and links are removed. If there is nothing it can show, it says so.
- If you make an allowed list, pays only the listings on it, each only to the wallet saved when you allowed it.
- Checks a listing without paying (`check`): the price, the receiving wallet, whether it is Verified, and whether the tool would pay it now or why not. A check is not an approval, and the listing can change before you pay.
- Shows what the wallet did (`check` with no listing): its last 10 USDC movements, what it paid in 24 hours and 7 days, the balance and the payments left this hour. It reads them from Solana's public server, which can take up to a minute. A total is left empty when those 10 movements do not reach back far enough.
- Signs on your computer with the small wallet's key. The key is read from the keychain to sign, and to find the wallet's address and balance. Payzilla's fee payer pays the network fee.

## Requirements
- Node.js 24 or newer.
- macOS: the built-in Keychain.
- Linux: `secret-tool` (package `libsecret-tools` on Debian and Ubuntu) and a running keyring (GNOME Keyring or KWallet).
- Windows: Windows PowerShell 5.1, which comes with Windows. The key is encrypted for your Windows user (DPAPI). On a company computer with PowerShell logging or transcription turned on, the key may be written to a log. Use a personal computer, or ask your admin.
- About 0.003 SOL in the wallet if you want to withdraw later. Payments themselves need no SOL.

### By hand (Windows, or if you prefer)
On Windows, open a normal PowerShell window, not "Run as administrator" (that one starts in `C:\Windows\System32`). Get the code and go into its folder:
```powershell
git clone --branch v0.4.1 https://github.com/payzillaai/payer.git payzilla-payer
cd payzilla-payer
```
In PowerShell, type `npm.cmd` where this page says `npm` (and `claude.cmd` if you installed Claude Code with npm). Windows often blocks the plain `npm` command with an error that a script "cannot be loaded". Or use Command Prompt, where plain `npm` works. You do not need to change any PowerShell setting. Copy each command exactly; in Command Prompt leave out the `# ...` notes.
```bash
npm ci --omit=dev --ignore-scripts
node src/small-wallet.ts init        # makes the wallet; prints only its address and a link to fund it
claude mcp add payzilla-wallet --scope user -- node "<full path>/src/server.ts"
claude mcp add --transport http --scope user payzilla https://paywith.payzilla.ai/mcp/read
```

## Connect another assistant
- The payer is a local MCP server over stdio. The command is `node`, the argument is the full path to `src/server.ts`.
- To find listings, the assistant also needs the Marketplace: the MCP address `https://paywith.payzilla.ai/mcp/read`.
- Claude Desktop (the chat app): the `claude mcp add` lines set up Claude Code only. Add the payer to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`; Windows: `%APPDATA%\Claude\`), then restart:
  ```json
  { "mcpServers": { "payzilla-wallet": { "command": "node", "args": ["<full path>/payer/src/server.ts"] } } }
  ```

## What the tool answers
| Answer | Meaning |
|---|---|
| `settled` | Paid. You get the transaction and the seller's answer, or a note that it cannot be shown. |
| `needs approval` | Paid nothing: above your cap, not on your allowed list, the listing's wallet changed since you allowed it, 10 payments in the last hour, or the tool is off. You get the pay link. |
| `refused` | Paid nothing, nothing was sent. For example, the wallet holds less than the price, or the terms did not match the listing. After 10 refused tries in an hour, it tries at most once a minute. |
| `unknown` | A payment may have been sent. The tool stops paying until you check. With a pending transaction: do not pay again; check it first. |
| `blocked` | An earlier payment is still open or unknown. |

## Everyday commands
```bash
node src/small-wallet.ts address                     # the address and the balances
node src/small-wallet.ts fund                        # the address and a link to send it USDC from a Solana wallet
node src/small-wallet.ts withdraw <address> <USDC>   # send USDC out; you type a confirmation word
node src/small-wallet.ts remove                      # delete the key; it refuses while USDC is left
node src/server.ts cap <USDC>                        # the most one payment can be (up to 10)
node src/server.ts allow <listing id>                # pay only allowed listings; you type a confirmation word
node src/server.ts allow list                        # the listings you allowed and their wallets
node src/server.ts allow remove <listing id>         # take one off the list
node src/server.ts allow any                         # delete the list: any Verified listing again
node src/server.ts paid-addresses on                 # also pay Unverified paid addresses (off by default); or: off
node src/server.ts clear                             # after an unknown answer, once you checked the chain
```
When you allow a listing, the tool saves the wallet Payzilla's service names at that moment. Check that wallet with the seller first. An empty list pays nothing. A program running as you can change the list, so the small balance stays the real limit.

To stop all payments, create an empty file named `off` in the tool's folder: `~/.payzilla-payer/assistant/off` on macOS and Linux, `%USERPROFILE%\.payzilla-payer\assistant\off` on Windows. Delete it to start again.

## Licence
MIT. See LICENSE.
