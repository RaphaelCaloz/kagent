package tool

import (
	"context"
	"fmt"
	"maps"
	"slices"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/kagent-dev/kagent/go/api/v1alpha3"
	"github.com/kagent-dev/kagent/go/core/internal/service/secretmaterial"
	"github.com/kagent-dev/kagent/go/core/internal/service/serviceerrors"
)

type ConfigMapEntry struct {
	Name  string
	Key   string
	Value string
}

func referencedConfigMaps(headers []v1alpha3.ValueRef, entries []ConfigMapEntry) (map[string]map[string]string, error) {
	if len(entries) == 0 {
		return nil, nil
	}
	type reference struct{ name, key string }
	references := make(map[reference]struct{}, len(headers))
	for _, header := range headers {
		from := header.ValueFrom
		if from != nil && from.Type == v1alpha3.ConfigMapValueSource {
			references[reference{from.Name, from.Key}] = struct{}{}
		}
	}

	configMaps := make(map[string]map[string]string)
	for _, entry := range entries {
		if _, ok := references[reference{entry.Name, entry.Key}]; !ok {
			return nil, serviceerrors.NewInvalidArgument(fmt.Sprintf("No HTTP header references ConfigMap %q with key %q", entry.Name, entry.Key), nil)
		}
		data := configMaps[entry.Name]
		if data == nil {
			data = make(map[string]string)
			configMaps[entry.Name] = data
		}
		if _, exists := data[entry.Key]; exists {
			return nil, serviceerrors.NewInvalidArgument(fmt.Sprintf("ConfigMap %q has more than one entry for key %q", entry.Name, entry.Key), nil)
		}
		data[entry.Key] = entry.Value
	}
	for _, header := range headers {
		from := header.ValueFrom
		if from == nil || from.Type != v1alpha3.ConfigMapValueSource {
			continue
		}
		if data, creating := configMaps[from.Name]; creating {
			if _, present := data[from.Key]; !present {
				return nil, serviceerrors.NewInvalidArgument(fmt.Sprintf("ConfigMap %q is being created without referenced key %q", from.Name, from.Key), nil)
			}
		}
	}
	return configMaps, nil
}

func (s *Service) createCompanionConfigMaps(ctx context.Context, owner *v1alpha3.RemoteMCPServer, configMaps map[string]map[string]string) error {
	for _, name := range slices.Sorted(maps.Keys(configMaps)) {
		configMap := &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:            name,
				Namespace:       owner.Namespace,
				OwnerReferences: []metav1.OwnerReference{secretmaterial.OwnerReferenceFor(owner, remoteMCPServerGVK)},
			},
			Data: configMaps[name],
		}
		if err := s.kubeClient.Create(ctx, configMap); err != nil {
			if apierrors.IsAlreadyExists(err) {
				return serviceerrors.NewInvalidArgument(fmt.Sprintf("ConfigMap %q already exists in namespace %q. Choose another name or select Existing ConfigMap.", name, owner.Namespace), nil)
			}
			return serviceerrors.NewInternal("Failed to create companion ConfigMap", err)
		}
	}
	return nil
}
