package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"net"
	"net/http"
	"net/http/cookiejar"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/ilia-rib/corp-wiki/internal/server"
)

// site запускает вики и даёт браузер, который не ходит по перенаправлениям сам.
func site(t *testing.T, o options) (*http.Client, func()) {
	t.Helper()
	if st, err := os.Stat("/.dockerenv"); err == nil && !st.IsDir() {
		t.Skip("в контейнере порт не меняется")
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	_ = os.Remove(filepath.Join(o.data, "listen.json"))
	go func() { done <- serve(ctx, o) }()
	if err := waitReady(o); err != nil {
		t.Fatal(err)
	}
	jar, _ := cookiejar.New(nil)
	c := &http.Client{Timeout: 5 * time.Second, Jar: jar, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return c, func() {
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Error(err)
			}
		case <-time.After(15 * time.Second):
			t.Error("сервер не остановился")
		}
	}
}

func location(t *testing.T, c *http.Client, url string) string {
	t.Helper()
	res, err := c.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.Header.Get("Location")
}

func alive(c *http.Client, addr string) bool {
	res, err := c.Get("https://" + addr + "/api/health")
	if err != nil {
		return false
	}
	res.Body.Close()
	return res.StatusCode == 200
}

func TestPortChange(t *testing.T) {
	a, b, web := freePort(t), freePort(t), freePort(t)
	o := options{data: t.TempDir(), https: a, http: web, tls: "auto"}
	var pc *ports
	hook = func(p *ports) { pc = p }
	defer func() { hook = nil }()
	c, stop := site(t, o)

	for _, n := range []int{0, 70000, 6000, portOf(a), portOf(web)} {
		if err := pc.Try(n); err == nil {
			t.Fatalf("порт %d принят", n)
		}
	}
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	if err := pc.Try(portOf(busy.Addr().String())); err == nil || !strings.Contains(err.Error(), "занят") {
		t.Fatal(err)
	}

	// Проверка: работают оба порта, отмена закрывает новый и ничего не сохраняет.
	if err := pc.Try(portOf(b)); err != nil {
		t.Fatal(err)
	}
	if !alive(c, a) || !alive(c, b) {
		t.Fatal("во время проверки должны работать оба порта")
	}
	if runtime.GOOS == "windows" { // на машине сборки права администратора есть, как и у службы
		if out, err := exec.Command("netsh", "advfirewall", "firewall", "show", "rule", ruleName(portOf(b))).CombinedOutput(); err != nil {
			t.Fatalf("правило брандмауэра не создано: %s", out)
		}
	}
	if got := location(t, c, "http://"+b+"/x"); got != "https://"+b+"/x" {
		t.Fatal(got)
	}
	pc.Cancel()
	if alive(c, b) || !alive(c, a) {
		t.Fatal("после отмены остаётся только прежний порт")
	}
	if runtime.GOOS == "windows" && exec.Command("netsh", "advfirewall", "firewall", "show", "rule", ruleName(portOf(b))).Run() == nil {
		t.Fatal("правило брандмауэра осталось после отмены")
	}
	if _, err := pc.Confirm(portOf(b)); err == nil {
		t.Fatal("подтверждён порт, который не проверяется")
	}

	// Подтверждение: прежний порт и HTTP ведут на новый, API на прежнем ещё отвечает.
	if err := pc.Try(portOf(b)); err != nil {
		t.Fatal(err)
	}
	if from, err := pc.Confirm(portOf(b)); err != nil || from != portOf(a) {
		t.Fatal(from, err)
	}
	for _, from := range []string{"https://" + a, "http://" + web, "http://" + a} {
		if got := location(t, c, from+"/a/5?x=1"); got != "https://"+b+"/a/5?x=1" {
			t.Fatalf("%s ведёт на %s", from, got)
		}
	}
	if !alive(c, a) || pc.Moved(portOf(a)) != portOf(b) || pc.Moved(portOf(b)) != 0 {
		t.Fatal("открытые вкладки должны узнать о переезде")
	}
	if actual(options{data: o.data}).https != b {
		t.Fatal("установщик не узнает новый адрес")
	}
	stop()

	// После перезапуска с прежними параметрами действует выбранный порт.
	c, stop = site(t, o)
	if alive(c, a) || !alive(c, b) {
		t.Fatal("выбор не сохранился")
	}
	stop()

	// Выбранный порт занят: вики поднимается на прежнем.
	other, err := net.Listen("tcp", b)
	if err != nil {
		t.Fatal(err)
	}
	c, stop = site(t, o)
	if s := pc.Status(); !alive(c, a) || s.Busy != portOf(b) || s.Port != portOf(a) {
		t.Fatalf("%+v", s)
	}
	stop()
	other.Close()

	// Параметры запуска поменяли позже: они важнее старого выбора.
	d := freePort(t)
	moved := o
	moved.https = d
	if chosen(moved).https != d || chosen(o).https != b {
		t.Fatal("неверный порядок параметров и настроек")
	}
	// Сброс с консоли возвращает порт из параметров.
	if err := setPort(options{data: o.data}, "reset"); err != nil {
		t.Fatal(err)
	}
	if chosen(o).https != a {
		t.Fatal("порт не сброшен")
	}
	if err := setPort(options{data: o.data}, strconv.Itoa(portOf(d))); err != nil || chosen(o).https != d {
		t.Fatal(err, chosen(o).https)
	}
	if setPort(options{data: o.data}, "6000") == nil || setPort(options{data: t.TempDir()}, "8443") == nil {
		t.Fatal("принят негодный порт или каталог")
	}
}

func TestPortTrialExpires(t *testing.T) {
	p := &ports{o: options{data: t.TempDir(), https: "127.0.0.1:1443", tls: "auto"}, base: "127.0.0.1:1443", start: func(l net.Listener) net.Listener { return l }}
	b := freePort(t)
	if fixedReason(p.o) != "" {
		t.Skip("в контейнере порт не меняется")
	}
	if err := p.Try(portOf(b)); err != nil {
		t.Fatal(err)
	}
	p.trial.timer.Reset(time.Millisecond)
	for range 100 {
		if p.Status().Trial == 0 {
			l, err := net.Listen("tcp", b)
			if err != nil {
				t.Fatal("порт не освобождён", err)
			}
			l.Close()
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("проверка не закончилась по времени")
}

// Файл от версии 1.1.1 не знает исходного адреса: им считается записанный.
func TestSetPortOldListenFile(t *testing.T) {
	dir := t.TempDir()
	b, _ := json.Marshal(map[string]string{"HTTP": ":80", "HTTPS": ":443", "TLS": "auto"})
	_ = os.WriteFile(filepath.Join(dir, "listen.json"), b, 0o600)
	o := options{data: dir, http: ":80", https: ":443", tls: "auto"}
	if fixedReason(o) != "" {
		t.Skip("в контейнере порт не меняется")
	}
	if err := setPort(options{data: dir, https: ":8443", tls: "auto"}, "9443"); err != nil || chosen(o).https != ":9443" {
		t.Fatal(err, chosen(o).https)
	}
	for _, x := range []options{{data: dir, https: ":443", tls: "proxy", http: ":80"}, {data: dir, https: ":443", tls: "auto", publicPort: "443"}} {
		if chosen(x) != x {
			t.Fatal("порт сменился там, где им управляет прокси или Docker")
		}
	}
	var _ server.PortControl = (*ports)(nil)
}
