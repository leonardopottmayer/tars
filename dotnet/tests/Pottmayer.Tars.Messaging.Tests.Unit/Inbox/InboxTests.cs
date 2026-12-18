using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Pottmayer.Tars.Core.Ddd;
using Pottmayer.Tars.Data.Abstractions.DataContext;
using Pottmayer.Tars.Data.Abstractions.Repositories;
using Pottmayer.Tars.Data.Abstractions.UnitOfWork;
using Pottmayer.Tars.Messaging.Abstractions;
using Pottmayer.Tars.Messaging.EntityFrameworkCore.DI;
using Pottmayer.Tars.Messaging.EntityFrameworkCore.Inbox;
using Pottmayer.Tars.Messaging.Tests.Unit.Outbox;

namespace Pottmayer.Tars.Messaging.Tests.Unit.Inbox;

public class InboxTests
{
    private static readonly ThingHappened Event = new(Guid.NewGuid(), DateTimeOffset.UtcNow, "hi");

    [Fact]
    public async Task A_redelivered_event_is_skipped()
    {
        var db = new FakeInboxDatabase();
        var inner = new CountingHandler();
        var handler = Wrap(inner, db, "orders.consumer");

        await handler.HandleAsync(Event, TestContext.Current.CancellationToken);
        await handler.HandleAsync(Event, TestContext.Current.CancellationToken);

        inner.Calls.Should().Be(1);
        db.Committed.Should().ContainSingle(m => m.Consumer == "orders.consumer" && m.EventId == Event.EventId
            && m.EventType == "tests.thing-happened");
    }

    [Fact]
    public async Task A_failed_handler_leaves_no_row_so_the_event_is_processed_again()
    {
        var db = new FakeInboxDatabase();
        var inner = new CountingHandler { FailNext = true };
        var handler = Wrap(inner, db, "orders.consumer");

        var first = () => handler.HandleAsync(Event, TestContext.Current.CancellationToken);
        await first.Should().ThrowAsync<InvalidOperationException>();
        db.Committed.Should().BeEmpty();

        await handler.HandleAsync(Event, TestContext.Current.CancellationToken);
        inner.Calls.Should().Be(2);
        db.Committed.Should().ContainSingle();
    }

    [Fact]
    public async Task Each_consumer_keeps_its_own_record()
    {
        var db = new FakeInboxDatabase();
        var a = new CountingHandler();
        var b = new CountingHandler();

        await Wrap(a, db, "a").HandleAsync(Event, TestContext.Current.CancellationToken);
        await Wrap(b, db, "b").HandleAsync(Event, TestContext.Current.CancellationToken);

        (a.Calls, b.Calls).Should().Be((1, 1));
    }

    [Fact]
    public async Task AddTarsInbox_wraps_the_assembly_handlers_on_the_given_database()
    {
        var db = new FakeInboxDatabase();
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton(TimeProvider.System);
        services.AddSingleton<IUnitOfWorkFactory>(db);
        services.AddScoped<IIntegrationEventHandler<ThingHappened>, CountingHandler>();

        services.AddTarsInbox(typeof(CountingHandler).Assembly, "orders");

        using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();
        var handler = scope.ServiceProvider.GetRequiredService<IIntegrationEventHandler<ThingHappened>>();

        handler.Should().BeOfType<InboxIntegrationEventHandler<ThingHappened>>()
            .Which.Inner.Should().BeOfType<CountingHandler>();

        await handler.HandleAsync(Event, TestContext.Current.CancellationToken);
        db.Keys.Should().Equal("orders");
        db.Committed.Should().ContainSingle().Which.Consumer.Should().Be(typeof(CountingHandler).FullName);
    }

    [Fact]
    public void AddTarsInbox_fails_when_no_handler_is_registered_yet()
    {
        var act = () => new ServiceCollection().AddTarsInbox(typeof(CountingHandler).Assembly, "orders");
        act.Should().Throw<InvalidOperationException>().WithMessage("*Register the handlers first*");
    }

    private static InboxIntegrationEventHandler<ThingHappened> Wrap(CountingHandler inner, FakeInboxDatabase db, string consumer)
        => new(inner, db, "orders", consumer, TimeProvider.System, NullLogger<InboxIntegrationEventHandler<ThingHappened>>.Instance);

    internal sealed class CountingHandler : IIntegrationEventHandler<ThingHappened>
    {
        public int Calls { get; private set; }
        public bool FailNext { get; set; }

        public Task HandleAsync(ThingHappened @event, CancellationToken cancellationToken = default)
        {
            Calls++;
            if (!FailNext)
                return Task.CompletedTask;

            FailNext = false;
            throw new InvalidOperationException("boom");
        }
    }

    /// <summary>A unit of work over an in-memory inbox: rows staged in the delegate commit only if it succeeds.</summary>
    private sealed class FakeInboxDatabase : IUnitOfWorkFactory, IInboxRepository
    {
        private readonly List<InboxMessage> _staged = [];

        public List<InboxMessage> Committed { get; } = [];
        public List<string> Keys { get; } = [];

        public IUnitOfWork Create(string databaseKey) => throw new NotSupportedException();

        public async Task ExecuteAsync(string databaseKey, Func<IDataContext, CancellationToken, Task> work,
            UnitOfWorkOptions? options = null, CancellationToken cancellationToken = default)
        {
            Keys.Add(databaseKey);
            _staged.Clear();
            await work(new Context(this), cancellationToken);
            Committed.AddRange(_staged);
        }

        public Task<T> ExecuteAsync<T>(string databaseKey, Func<IDataContext, CancellationToken, Task<T>> work,
            UnitOfWorkOptions? options = null, CancellationToken cancellationToken = default)
            => throw new NotSupportedException();

        public Task<bool> ContainsAsync(string consumer, Guid eventId, CancellationToken cancellationToken = default)
            => Task.FromResult(Committed.Any(m => m.Consumer == consumer && m.EventId == eventId));

        public Task AddAsync(InboxMessage message, CancellationToken cancellationToken = default)
        {
            _staged.Add(message);
            return Task.CompletedTask;
        }

        private sealed class Context(IInboxRepository inbox) : IDataContext
        {
            public IRepositoryResolver Resolver => throw new NotSupportedException();
            public TRepository AcquireRepository<TRepository>() where TRepository : class, IRepository => (TRepository)inbox;
            public Task CommitAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
            public void CollectDomainEvents(IHasDomainEvents aggregate) { }
            public ValueTask DisposeAsync() => ValueTask.CompletedTask;
        }
    }
}
