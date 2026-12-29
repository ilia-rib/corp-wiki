package server

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
)

// Порт веб-интерфейса меняется в два шага, чтобы администратор не отрезал себе доступ: сервер открывает новый порт
// рядом с прежним, а закрывает прежний только после захода по новому адресу.

type PortStatus struct {
	Port     int    `json:"port"`
	Scheme   string `json:"scheme"`
	Trial    int    `json:"trial,omitempty"`     // порт, который ждёт проверки
	Until    int64  `json:"until,omitempty"`     // до какого времени ждём
	Old      int    `json:"old,omitempty"`       // прежний порт, с него ещё перенаправляем
	OldUntil int64  `json:"old_until,omitempty"` // когда он закроется
	Firewall string `json:"firewall"`            // open: порт в брандмауэре открыли сами; manual: это делает администратор
	Busy     int    `json:"busy,omitempty"`      // выбранный порт заняла другая программа, поэтому работаем на прежнем
	Fixed    string `json:"fixed,omitempty"`     // почему порт нельзя сменить отсюда
}

type PortControl interface {
	Status() PortStatus
	Try(port int) error
	Confirm(port int) (from int, err error)
	Cancel()
	// Moved возвращает новый порт, если запрос пришёл на закрывающийся, иначе 0.
	Moved(port int) int
}

// PortError показывается администратору как есть.
type PortError string

func (e PortError) Error() string { return string(e) }

var errNoPorts = &apiError{Status: 404, Code: "not_found", Msg: "Смена порта недоступна"}

// LocalPort — порт сервера, на который пришёл запрос.
func LocalPort(ctx context.Context) int {
	a, _ := ctx.Value(http.LocalAddrContextKey).(net.Addr)
	if a == nil {
		return 0
	}
	_, p, _ := net.SplitHostPort(a.String())
	n, _ := strconv.Atoi(p)
	return n
}

func portFail(err error) error {
	var pe PortError
	if errors.As(err, &pe) {
		return bad("%s", string(pe))
	}
	return err
}

func (c *Ctx) getPort() error {
	if c.cfg.Port == nil {
		return errNoPorts
	}
	return c.JSON(struct {
		PortStatus
		Here bool `json:"here"` // администратор сидит за самим сервером: доступ с других компьютеров он ещё не проверил
	}{c.cfg.Port.Status(), net.ParseIP(c.IP).IsLoopback()})
}

func (c *Ctx) tryPort() error {
	var in struct{ Port int }
	if err := c.Body(&in); err != nil {
		return err
	}
	if c.cfg.Port == nil {
		return errNoPorts
	}
	if err := c.cfg.Port.Try(in.Port); err != nil {
		return portFail(err)
	}
	return c.getPort()
}

// confirmPort приходит со страницы, открытой по новому адресу: этим и доказано, что он доступен.
func (c *Ctx) confirmPort() error {
	if c.cfg.Port == nil {
		return errNoPorts
	}
	port := LocalPort(c.R.Context())
	from, err := c.cfg.Port.Confirm(port)
	if err != nil {
		return portFail(err)
	}
	if from != port {
		if err := c.db.Tx(func(tx *sql.Tx) error {
			return c.audit(tx, "settings_port_changed", "settings", 0, fmt.Sprintf("Порт: %d → %d", from, port))
		}); err != nil {
			return err
		}
	}
	return c.getPort()
}

func (c *Ctx) cancelPort() error {
	if c.cfg.Port == nil {
		return errNoPorts
	}
	c.cfg.Port.Cancel()
	return c.getPort()
}
