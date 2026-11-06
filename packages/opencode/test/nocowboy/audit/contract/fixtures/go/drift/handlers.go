package main

import "net/http"

func handleHealth(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
}

func handleOrphan(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusAccepted)
}
