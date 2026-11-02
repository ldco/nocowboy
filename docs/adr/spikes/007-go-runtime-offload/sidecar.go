// Minimal Go sidecar for S1: one JSON request per line over stdio, one reply per
// line. Evidence artifact for ADR-007; not part of the product, no build target.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

type request struct {
	N int `json:"n"`
}

type response struct {
	Sum int `json:"sum"`
}

func main() {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1<<20), 1<<20)
	writer := bufio.NewWriter(os.Stdout)
	defer writer.Flush()
	for scanner.Scan() {
		var req request
		if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
			continue
		}
		sum := 0
		for i := 1; i <= req.N; i++ {
			sum += i
		}
		payload, err := json.Marshal(response{Sum: sum})
		if err != nil {
			continue
		}
		fmt.Fprintln(writer, string(payload))
		writer.Flush()
	}
}
