Keeta Network Client and Anchor SDK Examples
============================================

This repository contains examples for using the Keeta Network Client and Anchor SDK's.  Each example is an independent demonstration of some aspect of the SDK's functionality.  The examples are not designed to be run in a specific order.

Feel free to explore the examples and modify them to suit your needs.  If you have any questions or suggestions, please open an issue in the repository.

Use `make help` to get a list of runnable examples.

Each example can then be run, for example as `make client/accounts-parse-metadata` which corresponds to the `src/client/accounts-parse-metadata.ts` file.

### C# examples

A C# port of selected anchor examples lives in [`csharp/`](csharp/). See [`csharp/README.md`](csharp/README.md) for setup and usage.

### Smart contract examples

Each runs on the Keeta test network, and has its own README and Makefile:

- [`contract-counter/`](contract-counter/): a counter that anyone can add one to. Build a contract reproducibly, test it on the contract engine, deploy it, call it and read its state.
- [`keeta-pet/`](keeta-pet/): a virtual pet game. A dApp signs contract calls through Keeta Wallet; pets level up, train their skills and compete on a scoreboard, and buy their meals from a second contract with a permissioned token.
