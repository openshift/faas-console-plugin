package config

import (
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

var _ = Describe("ValidateBinarySource", func() {
	BeforeEach(func() {
		origSource, origSubpath := FuncBinarySource, FuncBinarySubpath
		DeferCleanup(func() { FuncBinarySource, FuncBinarySubpath = origSource, origSubpath })
	})

	DescribeTable("validates the binary source settings",
		func(source, subpath string, wantErr string) {
			FuncBinarySource, FuncBinarySubpath = source, subpath
			err := ValidateBinarySource()
			if wantErr == "" {
				Expect(err).NotTo(HaveOccurred())
			} else {
				Expect(err).To(MatchError(ContainSubstring(wantErr)))
			}
		},
		Entry("unset source fails", "", "", "FUNC_BINARY_SOURCE must be set"),
		Entry("subpath without source fails", "", "func", "FUNC_BINARY_SUBPATH"),
		Entry("source with subpath is valid", "https://example.com/func.tar.gz", "func", ""),
		Entry("source without subpath is valid (plain binary URL)", "https://example.com/func", "", ""),
		Entry("tar.gz source with query string and subpath is valid", "https://example.com/func.tar.gz?v=1", "func", ""),
		Entry("subpath with plain binary source fails", "https://example.com/func", "func", "FUNC_BINARY_SUBPATH is only valid when FUNC_BINARY_SOURCE is a tar.gz download"),
		Entry("tar.gz source without subpath fails", "https://example.com/func.tar.gz", "", "FUNC_BINARY_SUBPATH is required when FUNC_BINARY_SOURCE is a tar.gz download"),
		Entry("tar.gz source with query string and no subpath fails", "https://example.com/func.tar.gz?v=1", "", "FUNC_BINARY_SUBPATH is required when FUNC_BINARY_SOURCE is a tar.gz download"),
		Entry("malformed URL fails", "https//example.com/func.tar.gz", "", "FUNC_BINARY_SOURCE must be a valid"),
		Entry("non-http scheme fails", "ftp://example.com/func", "", "FUNC_BINARY_SOURCE must be a valid"),
		Entry("hostless URL fails", "https:func", "", "FUNC_BINARY_SOURCE must be a valid"),
		Entry("http URL is valid", "http://example.com/func", "", ""),
	)
})
