# Linux launcher experiment

The [board](../ROUTING.md#local-work-board) works without Rust. This optional launcher checks for Node and local clients, then starts the same server. It has no crates or background process. It still needs Node and the files in this checkout.

From the repository root, run

```sh
rustc --edition=2021 -C opt-level=s -C strip=symbols native/start.rs -o orchestrino-board
./orchestrino-board check
./orchestrino-board up
```

`check` looks for programs on PATH. It does not test account access. `up` listens on loopback. Add `--runner` for launches or `--tailscale` after [private setup](../ROUTING.md#pair-a-phone). Use `./orchestrino-board pair` for another local link.

Run the argument and version checks with `rustc --edition=2021 --test native/start.rs -o orchestrino-board-test && ./orchestrino-board-test`.
