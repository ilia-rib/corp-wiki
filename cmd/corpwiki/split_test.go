package main

import (
	"context"
	"crypto/tls"
	"io"
	"net"
	"net/http"
	"testing"
	"time"
)

func freePort(t *testing.T) string {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().String()
}

// Один порт принимает и https, и адрес, набранный без него; молчащие соединения никому не мешают.
func TestPlainHTTPOnTLSPort(t *testing.T) {
	addr := freePort(t)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	o := options{data: t.TempDir(), https: addr, tls: "auto"}
	go func() { done <- serve(ctx, o) }()
	if err := waitReady(o); err != nil {
		t.Fatal(err)
	}
	for range 50 {
		c, err := net.Dial("tcp", addr)
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
	}
	c := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, ForceAttemptHTTP2: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := c.Get("http://" + addr + "/a/5?x=1")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if got := res.Header.Get("Location"); res.StatusCode != 307 || got != "https://"+addr+"/a/5?x=1" {
		t.Fatalf("%d %s", res.StatusCode, got)
	}
	res, err = c.Get("https://" + addr + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || res.ProtoMajor != 2 {
		t.Fatalf("%d %s %s", res.StatusCode, res.Proto, b)
	}
	if got := actual(options{data: o.data}); got.https != addr {
		t.Fatalf("адрес не сохранён: %+v", got)
	}
	if err := serve(ctx, options{data: t.TempDir(), https: addr, tls: "auto"}); err == nil {
		t.Fatal("второй сервер занял тот же порт")
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("сервер не остановился")
	}
}
