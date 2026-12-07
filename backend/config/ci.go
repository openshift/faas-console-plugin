package config

import (
	"fmt"
	"net/url"
	"os"
	"strings"
)

const FuncCLIVersionDefault = "knative-v1.24.0"

// FuncCLIVersion is the knative func CLI version installed by generated CI workflows.
// Override with FUNC_CLI_VERSION env var. Update the default when bumping knative.dev/func.
var FuncCLIVersion = func() string {
	if v := os.Getenv("FUNC_CLI_VERSION"); v != "" {
		return v
	}
	return FuncCLIVersionDefault
}()

// FuncBinarySource is the full URL the generated CI workflows download the func
// binary from (the productized CGW artifact)
var FuncBinarySource = os.Getenv("FUNC_BINARY_SOURCE")

// FuncBinarySubpath is the path of the func binary inside a tar.gz
var FuncBinarySubpath = os.Getenv("FUNC_BINARY_SUBPATH")

// ValidateBinarySource checks the binary source settings at startup so operator
// misconfiguration surfaces at deploy time instead of as a broken workflow in a
// user repository.
func ValidateBinarySource() error {
	if FuncBinarySubpath != "" && FuncBinarySource == "" {
		return fmt.Errorf("FUNC_BINARY_SUBPATH is set but FUNC_BINARY_SOURCE is not: the subpath is only valid together with a binary source")
	}
	if FuncBinarySource == "" {
		return fmt.Errorf("FUNC_BINARY_SOURCE must be set to the URL the generated CI workflows download the func binary from")
	}
	u, err := url.Parse(FuncBinarySource)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("FUNC_BINARY_SOURCE must be a valid http(s) URL, got %q", FuncBinarySource)
	}
	if FuncBinarySubpath != "" && !strings.HasSuffix(u.Path, ".tar.gz") {
		return fmt.Errorf("FUNC_BINARY_SUBPATH is only valid when FUNC_BINARY_SOURCE is a tar.gz download, got %q", FuncBinarySource)
	}
	if strings.HasSuffix(u.Path, ".tar.gz") && FuncBinarySubpath == "" {
		return fmt.Errorf("FUNC_BINARY_SUBPATH is required when FUNC_BINARY_SOURCE is a tar.gz download, got %q", FuncBinarySource)
	}
	return nil
}
