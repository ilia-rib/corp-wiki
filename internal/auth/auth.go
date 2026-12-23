// Package auth: пароли (Argon2id), одноразовые коды (TOTP), шифрование секретов.
package auth

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"os"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

const (
	argonTime    = 3
	argonMemory  = 64 * 1024
	argonThreads = 2
)

// slots ограничивает число одновременных вычислений Argon2: каждое занимает 64 МБ,
// поэтому поток запросов на вход не должен исчерпать память сервера.
var slots = make(chan struct{}, 4)

func derive(password string, salt []byte, t, m uint32, p uint8) []byte {
	slots <- struct{}{}
	defer func() { <-slots }()
	return argon2.IDKey([]byte(password), salt, t, m, p, 32)
}

func HashPassword(password string) string {
	salt := random(16)
	key := derive(password, salt, argonTime, argonMemory, argonThreads)
	b := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s", argonMemory, argonTime, argonThreads, b.EncodeToString(salt), b.EncodeToString(key))
}

func CheckPassword(hash, password string) bool {
	parts := strings.Split(hash, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var m, t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil {
		return false
	}
	salt, err1 := base64.RawStdEncoding.DecodeString(parts[4])
	key, err2 := base64.RawStdEncoding.DecodeString(parts[5])
	if err1 != nil || err2 != nil {
		return false
	}
	return subtle.ConstantTimeCompare(key, derive(password, salt, t, m, p)) == 1
}

var dummyHash = HashPassword("несуществующий пользователь")

// BurnPassword тратит столько же времени, сколько реальная проверка,
// чтобы по скорости ответа нельзя было узнать, существует ли логин.
func BurnPassword(password string) { CheckPassword(dummyHash, password) }

// MinLength: чем больше полномочий, тем длиннее пароль.
func MinLength(role string) int {
	switch role {
	case "admin":
		return 14
	case "head":
		return 12
	}
	return 10
}

var common = []string{"password", "qwerty", "йцукен", "123456", "пароль", "admin", "111111", "letmein"}

func ValidatePassword(role, login, password string) error {
	min := MinLength(role)
	if utf8.RuneCountInString(password) < min {
		return fmt.Errorf("пароль должен содержать не менее %d символов", min)
	}
	if len(password) > 512 {
		return errors.New("пароль слишком длинный")
	}
	low := strings.ToLower(password)
	if len(login) >= 3 && strings.Contains(low, strings.ToLower(login)) {
		return errors.New("пароль не должен содержать логин")
	}
	for _, c := range common {
		if strings.Contains(low, c) {
			return fmt.Errorf("пароль содержит слишком распространённое сочетание «%s»", c)
		}
	}
	classes, uniq := map[int]bool{}, map[rune]bool{}
	for _, r := range password {
		uniq[r] = true
		switch {
		case unicode.IsUpper(r):
			classes[0] = true
		case unicode.IsLower(r):
			classes[1] = true
		case unicode.IsDigit(r):
			classes[2] = true
		default:
			classes[3] = true
		}
	}
	need := 2
	if role != "employee" {
		need = 3
	}
	if len(classes) < need {
		return fmt.Errorf("используйте не менее %d видов символов: строчные, заглавные, цифры, знаки", need)
	}
	if len(uniq) < 6 {
		return errors.New("в пароле слишком мало разных символов")
	}
	return nil
}

// GeneratePassword выдаёт временный пароль без похожих символов (0/O, 1/l).
func GeneratePassword() string {
	const abc = "abcdefghijkmnpqrstuvwxyz"
	const up = "ABCDEFGHJKLMNPQRSTUVWXYZ"
	const dig = "23456789"
	var groups []string
	for i := 0; i < 4; i++ {
		groups = append(groups, pick(up, 1)+pick(abc, 3)+pick(dig, 1))
	}
	return strings.Join(groups, "-")
}

func pick(set string, n int) string {
	out := make([]byte, n)
	for i := range out {
		k, err := rand.Int(rand.Reader, big.NewInt(int64(len(set))))
		if err != nil {
			panic(err)
		}
		out[i] = set[k.Int64()]
	}
	return string(out)
}

func random(n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return b
}

func NewToken() string { return base64.RawURLEncoding.EncodeToString(random(32)) }

// HashToken: в базе хранится только хеш, утечка базы не даёт войти по чужой сессии.
func HashToken(t string) string { h := sha256.Sum256([]byte(t)); return hex.EncodeToString(h[:]) }

// ---- TOTP (RFC 6238) ----

const step = 30

func NewTOTPSecret() []byte { return random(20) }

func SecretText(secret []byte) string {
	return base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(secret)
}

func TOTPURI(issuer, account string, secret []byte) string {
	v := url.Values{"secret": {SecretText(secret)}, "issuer": {issuer}, "digits": {"6"}, "period": {"30"}}
	return "otpauth://totp/" + url.PathEscape(issuer+":"+account) + "?" + strings.ReplaceAll(v.Encode(), "+", "%20")
}

func TOTPCode(secret []byte, t time.Time) string { return codeAt(secret, t.Unix()/step) }

func codeAt(secret []byte, counter int64) string {
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], uint64(counter))
	m := hmac.New(sha1.New, secret)
	m.Write(buf[:])
	s := m.Sum(nil)
	o := s[len(s)-1] & 0xf
	return fmt.Sprintf("%06d", (binary.BigEndian.Uint32(s[o:])&0x7fffffff)%1000000)
}

// CheckTOTP возвращает номер принятого шага. Шаги не новее lastStep отвергаются:
// один и тот же код нельзя использовать дважды.
func CheckTOTP(secret []byte, code string, lastStep int64, now time.Time) (int64, bool) {
	code = strings.ReplaceAll(strings.TrimSpace(code), " ", "")
	cur := now.Unix() / step
	for c := cur - 1; c <= cur+1; c++ {
		if c > lastStep && subtle.ConstantTimeCompare([]byte(codeAt(secret, c)), []byte(code)) == 1 {
			return c, true
		}
	}
	return 0, false
}

func NewRecoveryCodes() []string {
	out := make([]string, 10)
	for i := range out {
		out[i] = pick("abcdefghjkmnpqrstuvwxyz23456789", 5) + "-" + pick("abcdefghjkmnpqrstuvwxyz23456789", 5)
	}
	return out
}

func NormalizeRecovery(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

// ---- шифрование секретов в базе ----

type Box struct {
	aead   cipher.AEAD
	macKey []byte
}

// OpenBox читает ключ из файла, при первом запуске создаёт его.
func OpenBox(path string) (*Box, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		raw = []byte(hex.EncodeToString(random(32)))
		if err = os.WriteFile(path, raw, 0o600); err != nil {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	}
	key, err := hex.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil || len(key) != 32 {
		return nil, fmt.Errorf("файл ключа %s повреждён", path)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	mk := sha256.Sum256(append([]byte("audit:"), key...))
	return &Box{aead, mk[:]}, err
}

func (b *Box) Seal(plain []byte) []byte {
	nonce := random(b.aead.NonceSize())
	return b.aead.Seal(nonce, nonce, plain, nil)
}

func (b *Box) Open(sealed []byte) ([]byte, error) {
	n := b.aead.NonceSize()
	if len(sealed) < n {
		return nil, errors.New("повреждённые данные")
	}
	return b.aead.Open(nil, sealed[:n], sealed[n:], nil)
}

// MAC подписывает строки журнала: без ключа пересчитать цепочку после правки базы нельзя.
func (b *Box) MAC(data string) string {
	m := hmac.New(sha256.New, b.macKey)
	m.Write([]byte(data))
	return hex.EncodeToString(m.Sum(nil))
}
