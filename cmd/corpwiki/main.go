// Команда corp-wiki: сервер корпоративной вики одним файлом.
package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // часовые пояса внутри файла: в Windows и минимальных контейнерах их нет

	"github.com/kardianos/service"

	"github.com/ilia-rib/corp-wiki/internal/server"
	"github.com/ilia-rib/corp-wiki/web"
)

var version = "dev"

type options struct {
	data, http, https, tls, cert, key, hosts, proxy, publicPort string
}

const usage = `corp-wiki — корпоративная вики одним файлом

Запуск:
  corp-wiki                      запустить сервер
  corp-wiki install              установить как службу и запустить (нужны права администратора)
  corp-wiki uninstall            удалить службу (данные остаются)
  corp-wiki start | stop         управление службой
  corp-wiki backup               сделать резервную копию
  corp-wiki restore ФАЙЛ.zip     развернуть копию в пустой каталог данных
  corp-wiki reset-admin ЛОГИН    новый временный пароль администратора и сброс его 2FA
  corp-wiki health               проверка, что сервер отвечает
  corp-wiki wait                 дождаться ответа сервера, не дольше минуты
  corp-wiki info                 адреса работающего сервера и код установки
  corp-wiki port НОМЕР           сменить порт веб-интерфейса, если зайти в настройки нельзя; port reset вернёт исходный
  corp-wiki version

Параметры ставятся после команды, каждый можно задать переменной окружения:
`

func main() {
	args := os.Args[1:]
	cmd := ""
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cmd, args = args[0], args[1:]
	}
	var o options
	fl := flag.NewFlagSet("corp-wiki", flag.ExitOnError)
	str := func(p *string, name, env, def, help string) {
		if v, ok := os.LookupEnv(env); ok {
			def = v
		}
		fl.StringVar(p, name, def, help+" ["+env+"]")
	}
	str(&o.data, "data", "WIKI_DATA", "data", "каталог данных")
	str(&o.http, "http", "WIKI_HTTP", ":8080", "адрес HTTP (перенаправляет на HTTPS)")
	str(&o.https, "https", "WIKI_HTTPS", ":8443", "адрес HTTPS")
	str(&o.tls, "tls", "WIKI_TLS", "auto", "auto: собственный сертификат; files: из файлов; off: только HTTP; proxy: HTTPS снимает внешний прокси")
	str(&o.cert, "cert", "WIKI_CERT", "", "файл сертификата для tls=files")
	str(&o.key, "key", "WIKI_KEY", "", "файл ключа для tls=files")
	str(&o.hosts, "hosts", "WIKI_HOSTS", "", "дополнительные имена и адреса сервера через запятую для сертификата")
	str(&o.proxy, "trust-proxy", "WIKI_TRUST_PROXY", "", "адреса доверенных прокси через запятую")
	str(&o.publicPort, "public-https-port", "WIKI_PUBLIC_HTTPS_PORT", "", "внешний порт HTTPS, если он отличается (Docker)")
	fl.Usage = func() {
		fmt.Fprint(fl.Output(), usage)
		fl.PrintDefaults()
	}
	_ = fl.Parse(args)
	abs, err := filepath.Abs(o.data)
	if err != nil {
		log.Fatal(err)
	}
	o.data = abs
	if err := run(cmd, o, fl.Args()); err != nil {
		fmt.Fprintln(os.Stderr, "Ошибка:", err)
		os.Exit(1)
	}
}

type program struct {
	o      options
	cancel context.CancelFunc
	done   chan error
}

func (p *program) Start(s service.Service) error {
	ctx, cancel := context.WithCancel(context.Background())
	p.cancel, p.done = cancel, make(chan error, 1)
	go func() {
		err := serve(ctx, p.o)
		p.done <- err
		if err != nil && ctx.Err() == nil {
			fmt.Fprintln(os.Stderr, "Ошибка:", err)
			os.Exit(1)
		}
	}()
	return nil
}

func (p *program) Stop(service.Service) error {
	p.cancel()
	select {
	case err := <-p.done:
		return err
	case <-time.After(20 * time.Second):
		return errors.New("сервер не остановился вовремя")
	}
}

func run(cmd string, o options, rest []string) error {
	svcArgs := []string{"run", "-data", o.data, "-http", o.http, "-https", o.https, "-tls", o.tls}
	for _, x := range [][2]string{{"-cert", o.cert}, {"-key", o.key}, {"-hosts", o.hosts}, {"-trust-proxy", o.proxy}, {"-public-https-port", o.publicPort}} {
		if x[1] != "" {
			svcArgs = append(svcArgs, x[0], x[1])
		}
	}
	svc, err := service.New(&program{o: o}, &service.Config{
		Name: "corp-wiki", DisplayName: "Corp Wiki", Description: "Корпоративная вики", Arguments: svcArgs,
		Option: service.KeyValue{"OnFailure": "restart", "Restart": "always"},
	})
	if err != nil {
		return err
	}
	switch cmd {
	case "":
		// Двойной щелчок по программе, когда служба уже работает: вторая копия с пустой базой только запутает.
		if runtime.GOOS == "windows" && service.Interactive() {
			if st, err := svc.Status(); err == nil && st == service.StatusRunning {
				o.data = filepath.Join(os.Getenv("ProgramData"), "CorpWiki")
				o.http, o.https = ":80", ":443"
				fmt.Println("Вики уже установлена и работает как служба, запускать её отдельно не нужно.")
				printInstalled(o)
				fmt.Println("\nОтдельная копия со своими данными запускается командой: corp-wiki run\nНажмите Enter, чтобы закрыть окно.")
				_, _ = fmt.Scanln()
				return nil
			}
		}
		return svc.Run()
	case "run":
		return svc.Run()
	case "install":
		if err := os.MkdirAll(o.data, 0o700); err != nil {
			return err
		}
		if err := svc.Install(); err != nil {
			return err
		}
		if err := svc.Start(); err != nil {
			return err
		}
		return announceInstalled(o)
	case "uninstall":
		_ = svc.Stop()
		return svc.Uninstall()
	case "start":
		return svc.Start()
	case "stop":
		if st, err := svc.Status(); err == nil && st == service.StatusStopped {
			return nil
		}
		return svc.Stop()
	case "info":
		printInstalled(o)
		return nil
	case "port":
		if len(rest) == 0 { // какой порт займёт сервер с этими параметрами: нужно установщику
			c := chosen(o)
			fmt.Println(portOf(*c.main()))
			return nil
		}
		return setPort(o, rest[0])
	case "version":
		fmt.Println(version)
		return nil
	case "health":
		return health(actual(o))
	case "wait":
		return waitReady(o)
	case "restore":
		if len(rest) != 1 {
			return errors.New("укажите файл копии: corp-wiki restore wiki-20260101-030000.zip")
		}
		if err := server.Restore(rest[0], o.data); err != nil {
			return err
		}
		fmt.Println("Копия развёрнута в", o.data)
		return nil
	case "backup", "reset-admin":
		app, err := server.New(server.Config{Data: o.data, Version: version})
		if err != nil {
			return err
		}
		defer app.Close()
		if cmd == "backup" {
			name, err := app.Backup()
			if err == nil {
				fmt.Println("Готово:", filepath.Join(o.data, "backups", name))
			}
			return err
		}
		if len(rest) != 1 {
			return errors.New("укажите логин: corp-wiki reset-admin ivanov")
		}
		pass, err := app.ResetAdmin(rest[0])
		if err != nil {
			return err
		}
		fmt.Printf("Временный пароль: %s\nПосле входа система попросит сменить его. 2FA сброшена, включите её заново.\nЕсли сервер запущен, перезапустите его, чтобы изменения вступили в силу.\n", pass)
		return nil
	}
	return fmt.Errorf("неизвестная команда %q, справка: corp-wiki run -h", cmd)
}

// waitReady ждёт, пока запущенная служба начнёт отвечать: первый запуск выпускает сертификаты и создаёт базу.
func waitReady(o options) error {
	var err error
	for deadline := time.Now().Add(time.Minute); time.Now().Before(deadline); time.Sleep(300 * time.Millisecond) {
		o := actual(o)
		if err = health(o); err == nil {
			if (o.tls == "auto" || o.tls == "files") && o.http != "" && !redirects(o) {
				fmt.Printf("Внимание: порт %s занят другой программой. Вики работает, но адрес набирайте полностью, с https://\n", strings.TrimPrefix(o.http, ":"))
			}
			return nil
		}
	}
	if s := lastError(o); s != "" {
		return errors.New("сервер не запустился: " + s)
	}
	return fmt.Errorf("сервер не ответил за минуту (%w), подробности в %s", err, filepath.Join(o.data, "logs"))
}

// redirects проверяет, что на порту HTTP отвечает именно вики.
func redirects(o options) bool {
	_, port, err := net.SplitHostPort(o.http)
	if err != nil {
		return false
	}
	c := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := c.Get("http://127.0.0.1:" + port + "/api/health")
	if err != nil {
		return false
	}
	res.Body.Close()
	return res.StatusCode == http.StatusTemporaryRedirect && strings.HasPrefix(res.Header.Get("Location"), "https://127.0.0.1")
}

// lastError достаёт из журнала последнюю причину остановки.
func lastError(o options) string {
	b, _ := os.ReadFile(filepath.Join(o.data, "logs", "corp-wiki.log"))
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		var e struct{ Level, Msg, Error string }
		if json.Unmarshal([]byte(lines[i]), &e) == nil && e.Level == "ERROR" && e.Msg == "остановка" {
			return e.Error
		}
	}
	return ""
}

func announceInstalled(o options) error {
	if err := waitReady(o); err != nil {
		return err
	}
	fmt.Println("Служба установлена и запущена. Данные:", o.data)
	printInstalled(o)
	return nil
}

// printInstalled показывает, куда заходить и с каким кодом, пока администратор ещё не создан.
func printInstalled(o options) {
	printURLs(actual(o))
	if b, err := os.ReadFile(filepath.Join(o.data, "setup-code.txt")); err == nil {
		fmt.Println("Код установки:", strings.TrimSpace(string(b)))
	}
}

// listen.json хранит адреса работающего сервера: службу могли поставить на другие порты, а установщик должен это знать.
// Base — адрес веб-интерфейса из параметров запуска, если порт сменили в настройках.
type listen struct{ HTTP, HTTPS, TLS, Hosts, PublicPort, Base string }

func saveListen(o options, base string) {
	b, _ := json.Marshal(listen{o.http, o.https, o.tls, o.hosts, o.publicPort, base})
	_ = os.WriteFile(filepath.Join(o.data, "listen.json"), b, 0o600)
}

func actual(o options) options {
	var l listen
	if b, err := os.ReadFile(filepath.Join(o.data, "listen.json")); err == nil && json.Unmarshal(b, &l) == nil {
		o.http, o.https, o.tls, o.hosts, o.publicPort = l.HTTP, l.HTTPS, l.TLS, l.Hosts, l.PublicPort
	}
	return o
}

func printURLs(o options) {
	scheme, addr := "https", o.https
	if o.tls == "off" || o.tls == "proxy" {
		scheme, addr = "http", o.http
	}
	_, port, _ := net.SplitHostPort(addr)
	if o.publicPort != "" && scheme == "https" {
		port = o.publicPort
	}
	suffix := ":" + port
	if scheme == "https" && port == "443" || scheme == "http" && port == "80" {
		suffix = ""
	}
	fmt.Println("Откройте в браузере любой из адресов:")
	if o.hosts != "" { // администратор назвал адреса сам: в контейнере свои адреса снаружи не видны
		for _, h := range strings.FieldsFunc(o.hosts, func(r rune) bool { return r == ',' || r == ' ' }) {
			fmt.Printf("  %s://%s%s\n", scheme, h, suffix)
		}
		return
	}
	for _, h := range localHosts("") {
		if ip := net.ParseIP(h); ip != nil && (ip.IsLoopback() || ip.To4() == nil) {
			continue
		}
		fmt.Printf("  %s://%s%s\n", scheme, h, suffix)
	}
}

func health(o options) error {
	url, tr := "https://", &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}} // проверяем сами себя на localhost
	addr := o.https
	if o.tls == "off" || o.tls == "proxy" {
		url, addr = "http://", o.http
	}
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	res, err := (&http.Client{Timeout: 5 * time.Second, Transport: tr}).Get(url + "127.0.0.1:" + port + "/api/health")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("ответ %d", res.StatusCode)
	}
	return nil
}

// hook отдаёт тестам управление портами.
var hook func(*ports)

func serve(ctx context.Context, o options) (err error) {
	if err := os.MkdirAll(filepath.Join(o.data, "logs"), 0o700); err != nil {
		return err
	}
	rot := &rotator{path: filepath.Join(o.data, "logs", "corp-wiki.log"), limit: 10 << 20, keep: 5}
	defer rot.Close()
	logger := slog.New(slog.NewJSONHandler(rot, nil))
	defer func() { // у службы нет консоли: причина остановки должна остаться в журнале
		if err != nil {
			logger.Error("остановка", "error", err.Error())
		}
	}()

	var trusted []netip.Prefix
	for _, s := range strings.FieldsFunc(o.proxy, func(r rune) bool { return r == ',' || r == ' ' }) {
		p, err := netip.ParsePrefix(s)
		if err != nil {
			ip, err2 := netip.ParseAddr(s)
			if err2 != nil {
				return fmt.Errorf("trust-proxy: %w", err)
			}
			p = netip.PrefixFrom(ip, ip.BitLen())
		}
		trusted = append(trusted, p)
	}
	pc := &ports{log: logger}
	if hook != nil {
		hook(pc)
	}
	app, err := server.New(server.Config{Data: o.data, Version: version, Secure: o.tls != "off", TrustProxy: trusted, Web: web.FS(), Log: logger, Port: pc})
	if err != nil {
		return err
	}
	defer app.Close()
	go app.Maintenance(ctx)

	newServer := func(h http.Handler) *http.Server {
		return &http.Server{Handler: h, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Minute, WriteTimeout: 30 * time.Minute,
			IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 64 << 10, ErrorLog: log.New(io.Discard, "", 0)}
	}
	var servers []*http.Server
	errs := make(chan error, 4)
	pc.errs = errs
	switch o.tls {
	case "auto", "files":
		cfg := &tls.Config{MinVersion: tls.VersionTLS12}
		var ca []byte
		if o.tls == "auto" {
			m, err := newCertManager(filepath.Join(o.data, "tls"), o.hosts)
			if err != nil {
				return err
			}
			cfg.GetCertificate, ca = m.get, m.caPEM
		} else {
			if _, err := tls.LoadX509KeyPair(o.cert, o.key); err != nil {
				return err
			}
			// Файлы перечитываются: продлённый сертификат подхватится без перезапуска.
			cfg.GetCertificate = func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
				c, err := tls.LoadX509KeyPair(o.cert, o.key)
				return &c, err
			}
		}
		s := newServer(withCA(pc.follow(app.Handler()), ca))
		s.TLSConfig = cfg
		r := newServer(withCA(redirect(pc, o.publicPort), ca))
		servers = append(servers, s, r)
		pc.start = func(l net.Listener) net.Listener {
			both := split(l)
			go func() { pc.served(both, s.ServeTLS(side{both, both.tls}, "", "")) }()
			go func() { _ = r.Serve(side{both, both.plain}) }()
			return both
		}
		if o.http != "" {
			go func() {
				// Порт 80 часто занят (например, IIS). Без перенаправления вики работает, поэтому это не повод останавливаться.
				l, err := net.Listen("tcp", o.http)
				if err == nil {
					err = r.Serve(l)
				}
				if err != nil && !errors.Is(err, http.ErrServerClosed) {
					logger.Warn("перенаправление с HTTP не работает", "address", o.http, "error", err.Error())
				}
			}()
		}
	case "off", "proxy":
		s := newServer(pc.follow(app.Handler()))
		servers = append(servers, s)
		pc.start = func(l net.Listener) net.Listener {
			go func() { pc.served(l, s.Serve(l)) }()
			return l
		}
	default:
		return fmt.Errorf("неизвестный режим tls=%s", o.tls)
	}
	if err := pc.open(o); err != nil {
		return busyPort(err)
	}
	defer pc.close()
	saveListen(pc.o, pc.base)
	logger.Info("запуск", "version", version, "data", o.data)
	if service.Interactive() {
		fmt.Println("corp-wiki", version, "запущена. Данные:", o.data)
		printURLs(pc.o)
		if o.tls == "off" {
			fmt.Println("ВНИМАНИЕ: шифрование выключено, пароли идут по сети открытым текстом.")
		}
		if code := app.SetupCode(); code != "" {
			fmt.Printf("\n  Первый запуск. Код установки: %s\n\n", code)
		}
	}
	select {
	case err = <-errs:
	case <-ctx.Done():
		err = nil
	}
	sd, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, s := range servers {
		_ = s.Shutdown(sd)
	}
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return busyPort(err)
}

func busyPort(err error) error {
	if op := (*net.OpError)(nil); errors.As(err, &op) && op.Op == "listen" {
		return fmt.Errorf("не удалось занять порт, возможно, его использует другая программа: %w", err)
	}
	return err
}

// withCA отдаёт корневой сертификат: установив его один раз, пользователь избавляется от предупреждения браузера.
func withCA(next http.Handler, ca []byte) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ca.crt" && ca != nil {
			w.Header().Set("Content-Type", "application/x-x509-ca-cert")
			w.Header().Set("Content-Disposition", `attachment; filename="corp-wiki-ca.crt"`)
			_, _ = w.Write(ca)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// redirect переводит с HTTP на HTTPS. Адрес, набранный без https:// прямо на порту вики, остаётся на том же порту.
func redirect(pc *ports, public string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s, here := pc.Status(), server.LocalPort(r.Context())
		port := s.Port
		if n, err := strconv.Atoi(public); err == nil {
			port = n
		} else if here == s.Trial && here != 0 {
			port = here
		}
		redirectTo(w, r, "https", port)
	})
}

func redirectTo(w http.ResponseWriter, r *http.Request, scheme string, port int) {
	host := r.Host
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	if strings.ContainsAny(host, "/\\@") || host == "" {
		http.Error(w, "bad host", 400)
		return
	}
	if scheme == "https" && port == 443 || scheme == "http" && port == 80 {
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
	} else {
		host = net.JoinHostPort(host, strconv.Itoa(port))
	}
	http.Redirect(w, r, scheme+"://"+host+r.URL.RequestURI(), http.StatusTemporaryRedirect)
}
