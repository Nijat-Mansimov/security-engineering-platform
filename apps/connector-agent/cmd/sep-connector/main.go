// Command sep-connector is the Security Engineering Platform connector agent.
//
//	sep-connector run [--once]   enroll if needed, then process jobs
//	sep-connector version
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/sep/connector-agent/internal/agent"
	"github.com/sep/connector-agent/internal/config"
	"github.com/sep/connector-agent/internal/update"
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	log := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	command := "run"
	if len(args) > 0 {
		command, args = args[0], args[1:]
	}
	switch command {
	case "version":
		fmt.Println(agent.Version)
		return 0
	case "run":
		fs := flag.NewFlagSet("run", flag.ContinueOnError)
		once := fs.Bool("once", false, "run one cycle and exit")
		if err := fs.Parse(args); err != nil {
			return 2
		}
		cfg, err := config.Load(os.Getenv)
		if err != nil {
			log.Error("invalid configuration", "error", err.Error())
			return 2
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		err = agent.New(cfg, log).Run(ctx, *once)
		if errors.Is(err, update.ErrRestartRequired) {
			log.Info("restarting for update")
			return 3
		}
		if err != nil {
			log.Error("agent stopped", "error", err.Error())
			return 1
		}
		return 0
	default:
		fmt.Fprintln(os.Stderr, "usage: sep-connector run [--once] | version")
		return 2
	}
}
