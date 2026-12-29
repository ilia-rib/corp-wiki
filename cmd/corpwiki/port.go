package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/ilia-rib/corp-wiki/internal/server"
)

const (
	trialTime = 5 * time.Minute  // сколько новый порт ждёт проверки
	graceTime = 10 * time.Minute // сколько прежний порт перенаправляет на новый
)

// unsafePorts: эти порты браузеры не открывают ни при каких настройках.
var unsafePorts = []int{1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
	389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080}

func checkPort(n int) error {
	if n < 1 || n > 65535 {
		return server.PortError("Порт — это число от 1 до 65535")
	}
	if slices.Contains(unsafePorts, n) {
		return server.PortError(fmt.Sprintf("Порт %d браузеры не открывают: он закреплён за другой службой. Выберите другой, например 8443", n))
	}
	return nil
}

func portOf(addr string) int {
	_, p, _ := net.SplitHostPort(addr)
	n, _ := strconv.Atoi(p)
	return n
}

func withPort(addr string, port int) string {
	host, _, _ := net.SplitHostPort(addr)
	return net.JoinHostPort(host, strconv.Itoa(port))
}

// main возвращает адрес веб-интерфейса: HTTPS, а без шифрования HTTP.
func (o *options) main() *string {
	if o.tls == "off" || o.tls == "proxy" {
		return &o.http
	}
	return &o.https
}

// portFile хранит порт, выбранный в настройках, и адрес из параметров запуска, вместо которого он действует.
// Если параметры потом поменяли, выбор теряет силу: побеждает более позднее решение. Старые версии файл не читают и работают на порту из параметров.
type portFile struct {
	Port int    `json:"port"`
	Base string `json:"base"`
}

func portPath(data string) string { return filepath.Join(data, "port.json") }

func savePort(data string, port int, base string) error {
	if port == portOf(base) {
		if err := os.Remove(portPath(data)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	b, _ := json.Marshal(portFile{port, base})
	tmp := portPath(data) + ".new"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, portPath(data))
}

// chosen накладывает порт из настроек на параметры запуска.
func chosen(o options) options {
	var p portFile
	b, err := os.ReadFile(portPath(o.data))
	if err != nil || json.Unmarshal(b, &p) != nil || fixedReason(o) != "" || checkPort(p.Port) != nil {
		return o
	}
	if a := o.main(); p.Base == *a {
		*a = withPort(*a, p.Port)
	}
	return o
}

func fixedReason(o options) string {
	if o.tls == "proxy" {
		return "Вики работает за внешним прокси, порт для пользователей задаётся в нём."
	}
	if _, err := os.Stat("/.dockerenv"); err == nil || o.publicPort != "" {
		return "Вики работает в Docker. Порт меняется в docker-compose.yml, в строке «443:8443»: первое число — порт для пользователей."
	}
	return ""
}

// ports держит открытые порты веб-интерфейса.
type ports struct {
	mu       sync.Mutex
	o        options // действующие адреса
	base     string  // адрес из параметров запуска
	log      *slog.Logger
	start    func(net.Listener) net.Listener // запускает обслуживание порта
	errs     chan<- error
	cur      net.Listener
	trial    *extra
	old      *extra
	busy     int
	firewall string
}

// extra — второй порт рядом с основным, закроется сам.
type extra struct {
	l     net.Listener
	port  int
	until time.Time
	timer *time.Timer
}

func (e *extra) close() {
	e.timer.Stop()
	_ = e.l.Close()
}

// open занимает порт. Если выбранный в настройках порт не освобождается, вики поднимается на порту из параметров: лучше прежний адрес, чем никакого.
func (p *ports) open(o options) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	want := chosen(o)
	p.base, p.o = *o.main(), want
	var l net.Listener
	var err error
	for range 10 {
		if l, err = net.Listen("tcp", *want.main()); err == nil || *want.main() == p.base {
			break
		}
		time.Sleep(300 * time.Millisecond)
	}
	if err != nil && *want.main() != p.base {
		p.log.Warn("порт из настроек занят, работаем на прежнем", "address", *want.main(), "error", err.Error())
		p.busy, p.o = portOf(*want.main()), o
		l, err = net.Listen("tcp", p.base)
	}
	if err != nil {
		return err
	}
	p.cur = p.start(l)
	return nil
}

func (p *ports) Status() server.PortStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	s := server.PortStatus{Port: portOf(*p.o.main()), Scheme: "https", Firewall: "manual", Busy: p.busy, Fixed: fixedReason(p.o)}
	if p.o.tls == "off" {
		s.Scheme = "http"
	}
	if p.firewall != "" {
		s.Firewall = p.firewall
	} else if runtime.GOOS == "windows" {
		s.Firewall = "open"
	}
	if p.trial != nil {
		s.Trial, s.Until = p.trial.port, p.trial.until.Unix()
	}
	if p.old != nil {
		s.Old, s.OldUntil = p.old.port, p.old.until.Unix()
	}
	return s
}

func (p *ports) Try(port int) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if s := fixedReason(p.o); s != "" {
		return server.PortError(s)
	}
	if err := checkPort(port); err != nil {
		return err
	}
	if port == portOf(*p.o.main()) {
		return server.PortError(fmt.Sprintf("Вики уже работает на порту %d", port))
	}
	if p.trial != nil && p.trial.port == port {
		p.trial.timer.Reset(trialTime)
		p.trial.until = time.Now().Add(trialTime)
		return nil
	}
	if p.o.tls != "off" && port == portOf(p.o.http) {
		return server.PortError(fmt.Sprintf("Порт %d вики уже использует: с него она переводит на защищённый адрес. Выберите другой", port))
	}
	p.cancel()
	if p.old != nil && p.old.port == port { // передумали и возвращаются на ещё не закрытый порт
		p.old.close()
		p.old = nil
	}
	l, err := net.Listen("tcp", withPort(p.base, port))
	if err != nil {
		p.log.Warn("новый порт не открылся", "port", port, "error", err.Error())
		return server.PortError(fmt.Sprintf("Порт %d занят другой программой или недоступен. Выберите другой", port))
	}
	p.firewall = openFirewall(port, p.log)
	t := &extra{l: p.start(l), port: port, until: time.Now().Add(trialTime)}
	t.timer = time.AfterFunc(trialTime, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.trial == t {
			p.cancel()
		}
	})
	p.trial = t
	return nil
}

func (p *ports) cancel() {
	if p.trial != nil {
		p.trial.close()
		closeFirewall(p.trial.port)
		p.trial = nil
	}
}

func (p *ports) Cancel() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.cancel()
}

func (p *ports) Confirm(port int) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	from := portOf(*p.o.main())
	if port == from {
		return from, nil
	}
	if p.trial == nil || p.trial.port != port {
		return from, server.PortError("Время проверки вышло, порт остался прежним. Попробуйте ещё раз")
	}
	if err := savePort(p.o.data, port, p.base); err != nil {
		return from, err
	}
	p.trial.timer.Stop()
	if p.old != nil {
		p.old.close()
	}
	old := &extra{l: p.cur, port: from, until: time.Now().Add(graceTime)}
	old.timer = time.AfterFunc(graceTime, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.old == old {
			old.close()
			p.old = nil
			if from != portOf(p.base) {
				closeFirewall(from)
			}
		}
	})
	p.old, p.cur, p.trial, p.busy = old, p.trial.l, nil, 0
	*p.o.main() = withPort(p.base, port)
	saveListen(p.o, p.base)
	p.log.Info("порт изменён", "from", from, "to", port)
	return from, nil
}

func (p *ports) Moved(port int) int {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.old != nil && p.old.port == port {
		return portOf(*p.o.main())
	}
	return 0
}

// served сообщает об остановке порта. Закрытый намеренно вспомогательный порт ошибкой не считается.
func (p *ports) served(l net.Listener, err error) {
	p.mu.Lock()
	main := p.cur == l || p.cur == nil
	p.mu.Unlock()
	if main {
		p.errs <- err
	}
}

func (p *ports) close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.cancel()
	if p.old != nil {
		p.old.timer.Stop()
	}
}

// follow переводит страницы с закрывающегося порта на новый.
func (p *ports) follow(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && filepath.Ext(r.URL.Path) == "" && !isAPI(r.URL.Path) {
			if to := p.Moved(server.LocalPort(r.Context())); to != 0 {
				redirectTo(w, r, p.Status().Scheme, to)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func isAPI(path string) bool { return len(path) >= 5 && path[:5] == "/api/" }

// ---- брандмауэр Windows ----

func ruleName(port int) string { return fmt.Sprintf("name=Corp Wiki %d", port) }

// openFirewall разрешает порт в брандмауэре Windows: служба работает от имени системы и вправе это сделать.
func openFirewall(port int, log *slog.Logger) string {
	if runtime.GOOS != "windows" {
		return "manual"
	}
	closeFirewall(port)
	out, err := exec.Command("netsh", "advfirewall", "firewall", "add", "rule", ruleName(port), "dir=in", "action=allow", "protocol=TCP", fmt.Sprintf("localport=%d", port), "profile=domain,private").CombinedOutput()
	if err != nil {
		log.Warn("брандмауэр не настроен", "port", port, "error", err.Error(), "output", string(out))
		return "manual"
	}
	return "open"
}

func closeFirewall(port int) {
	if runtime.GOOS == "windows" {
		_ = exec.Command("netsh", "advfirewall", "firewall", "delete", "rule", ruleName(port)).Run()
	}
}

// ---- смена порта с консоли ----

// setPort нужен, когда по нынешнему адресу зайти нельзя.
func setPort(o options, arg string) error {
	var l listen
	if b, err := os.ReadFile(filepath.Join(o.data, "listen.json")); err != nil || json.Unmarshal(b, &l) != nil {
		return fmt.Errorf("в каталоге %s нет данных о запущенной вики. Укажите каталог ключом -data", o.data)
	}
	if o.http, o.https, o.tls, o.publicPort = l.HTTP, l.HTTPS, l.TLS, l.PublicPort; l.Base != "" {
		*o.main() = l.Base
	}
	if s := fixedReason(o); s != "" {
		return errors.New(s)
	}
	base := *o.main()
	port := portOf(base)
	if arg != "reset" {
		var err error
		if port, err = strconv.Atoi(arg); err != nil {
			return errors.New("укажите номер порта, например: corp-wiki port 8443, или reset, чтобы вернуть порт из параметров запуска")
		}
		if err := checkPort(port); err != nil {
			return err
		}
		if o.tls != "off" && port == portOf(o.http) {
			return fmt.Errorf("порт %d вики использует для перехода на защищённый адрес", port)
		}
	}
	if err := savePort(o.data, port, base); err != nil {
		return err
	}
	fmt.Printf("Порт %d сохранён. Перезапустите службу, чтобы он начал действовать, и откройте его в брандмауэре.\n", port)
	return nil
}
